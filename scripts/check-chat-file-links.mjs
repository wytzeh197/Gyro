import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import {
  bareChatUrl,
  chatBareUrlPattern,
  linkedChatFile,
  parseChatEmphasis,
  parseChatMarkdownLink,
  chatInlineTokenPattern,
  isCitedImageTarget,
  markdownImageTargets,
} from "../packages/ui/src/chat-file-links.ts";
import { replyLinkMark } from "../packages/ui/src/external-links.ts";
assert.deepEqual(
  linkedChatFile("Launch demo", "/Users/me/Screen Recording (2).mov"),
  {
    target: "/Users/me/Screen Recording (2).mov",
    name: "Launch demo",
    kind: "video",
    local: true,
  },
);
assert.equal(
  linkedChatFile("", "file:///Users/me/My%20report.pdf").name,
  "My report.pdf",
);
assert.equal(
  linkedChatFile("Budget", "https://example.com/budget.xlsx?download=1#sheet")
    .kind,
  "file",
);
assert.equal(
  linkedChatFile("Spec.pdf", "https://example.com/download?id=42").kind,
  "pdf",
);
assert.equal(linkedChatFile("", "/tmp/chart.png").kind, "image");
// Markdown escapes spaces in local image paths; the file on disk does not.
assert.equal(
  linkedChatFile(
    "Runs",
    "/Users/me/Library/Application%20Support/Gyro/browser-captures/runs.png",
    true,
  ).target,
  "/Users/me/Library/Application Support/Gyro/browser-captures/runs.png",
);
assert.equal(linkedChatFile("", "/tmp/100%.png").target, "/tmp/100%.png");
assert.equal(linkedChatFile("bad", "/tmp/a%0A.png"), undefined);
assert.equal(
  linkedChatFile("Source", "/tmp/code.ts:12").target,
  "/tmp/code.ts",
);
assert.equal(linkedChatFile("Docs", "https://example.com/docs"), undefined);
for (const target of [
  "javascript:alert(1)",
  "data:text/html,hello",
  "file://other-host/share/a.pdf",
  "//example.com/a.pdf",
  "/tmp/a\n.pdf",
])
  assert.equal(linkedChatFile("bad", target), undefined);
assert.equal(linkedChatFile("Video", "/tmp/demo.mov", true).kind, "video");
assert.equal(linkedChatFile("Audio", "/tmp/demo.mp3", true).kind, "audio");
const markdown =
  "Here is ![Demo](/tmp/Screen Recording (2).mov) and [Report](</tmp/My Report.pdf>) plus [Docs](https://example.com/docs).";
const links = markdown
  .split(chatInlineTokenPattern)
  .map(parseChatMarkdownLink)
  .filter(Boolean);
assert.equal(links.length, 3);
assert.equal(links[0].target, "/tmp/Screen Recording (2).mov");
assert.equal(links[0].image, true);
assert.equal(links[1].target, "/tmp/My Report.pdf");
assert.equal(
  parseChatMarkdownLink('[Report](https://example.com/report.pdf "Q4 report")')
    .target,
  "https://example.com/report.pdf",
);
assert.equal(
  "`[Code](/tmp/a.pdf)`".split(chatInlineTokenPattern).filter(Boolean).length,
  1,
);
assert.equal(isCitedImageTarget("images/composer.png"), true);
assert.equal(isCitedImageTarget("/tmp/shot.webp"), true);
assert.equal(isCitedImageTarget("file:///tmp/shot.jpg"), true);
assert.equal(isCitedImageTarget("../secret.png"), false);
assert.equal(isCitedImageTarget("https://example.com/a.png"), false);
assert.equal(isCitedImageTarget("/tmp/a.gif"), false);
assert.equal(isCitedImageTarget("notes\n.png"), false);
const cited =
  "![Composer with the microphone left of Send](images/composer.png)\n\n`images/composer.png`";
assert.equal(markdownImageTargets(cited).has("images/composer.png"), true);
assert.equal(markdownImageTargets("see `images/other.png`").size, 0);
// A bare URL in a reply is a link, not grey text the user has to copy.
assert.equal(bareChatUrl("https://gyro.dev"), "https://gyro.dev");
assert.equal(
  bareChatUrl("https://gyro.dev/docs)."),
  "https://gyro.dev/docs",
  "a sentence's closing bracket must not become part of the href",
);
assert.equal(
  bareChatUrl("https://example.com/a_(b)"),
  "https://example.com/a_(b)",
  "brackets the URL opened itself stay",
);
assert.equal(bareChatUrl("https://gyro.dev."), "https://gyro.dev");
assert.equal(bareChatUrl("https://"), undefined);
assert.equal(bareChatUrl("javascript:alert(1)"), undefined);
assert.deepEqual(
  "see https://gyro.dev now".split(chatBareUrlPattern).filter(Boolean),
  ["see ", "https://gyro.dev", " now"],
);
// Only hosts Gyro can name with confidence earn a mark; a lookalike host or a
// non-web scheme must stay a plain link instead of borrowing the logo.
assert.equal(replyLinkMark("https://github.com/gyro-dev/gyro/pull/12"), "github");
assert.equal(replyLinkMark("https://gist.github.com/abc"), "github");
assert.equal(replyLinkMark("https://www.github.com/x/y"), "github");
assert.equal(replyLinkMark("https://example.com/github.com"), undefined);
assert.equal(replyLinkMark("https://notgithub.com/x"), undefined);
assert.equal(replyLinkMark("mailto:hi@gyro.dev"), undefined);
// Emphasis holds code spans whole and leaves code-like prose alone.
const emphasisIn = (text) =>
  text
    .split(chatInlineTokenPattern)
    .map((part) => part && parseChatEmphasis(part))
    .filter(Boolean)
    .map(({ tag, content }) => `${tag}:${content}`);
for (const [text, expected] of [
  ["**Popover (`a.mjs`)**", ["strong:Popover (`a.mjs`)"]],
  ["**Globs `src/*.ts` and `**`**", ["strong:Globs `src/*.ts` and `**`"]],
  ["*see `a*b`* and _use `my_var`_", ["em:see `a*b`", "em:use `my_var`"]],
  ["**a *b***", ["strong:a *b*"]],
  ["***`both`***", ["strong:*`both`*"]],
  ["**A****B**", ["strong:A", "strong:B"]],
  ["**stray ` tick**", ["strong:stray ` tick"]],
  ["**Title*", []],
  ["2 * 3 * 4, 2*3*4, snake_case_name, __init__", []],
  ["*.ts, src/* and src/**/*.ts and lib/**", []],
  ["`**not bold**` and `*not italic*`", []],
])
  assert.deepEqual(emphasisIn(text), expected, text);
// An image stays its own token, so the row under the reply still finds it.
assert.equal(markdownImageTargets("*![Shot](a.png)*").has("a.png"), true);
// Unclosed emphasis in a long streaming reply must not stall the split.
const started = performance.now();
for (const unit of ["*a ", "**a ", "**a `b ", "_a ", "`", "**a *b "])
  unit.repeat(4000).split(chatInlineTokenPattern);
assert.ok(performance.now() - started < 5000, "inline split must stay fast");

// The reply itself renders the code element, not literal backticks.
const root = fileURLToPath(new URL("../", import.meta.url));
const requireUi = createRequire(`${root}packages/ui/package.json`);
const requireDesktop = createRequire(`${root}apps/desktop/package.json`);
const { build } = createRequire(requireDesktop.resolve("vite"))("esbuild");
const compiled = await build({
  stdin: {
    contents:
      'export { AssistantResponse } from "./packages/ui/src/surfaces.tsx"; export { ChatQuestionPopup, InlineMarkdown } from "./packages/ui/src/chat-question-popup.tsx"; export { ArtifactContentRenderer } from "./packages/ui/src/artifacts/artifact-renderer.tsx"; export { inlineMarkdownText } from "./packages/ui/src/inline-markdown.tsx";',
    resolveDir: root,
    loader: "tsx",
  },
  bundle: true,
  format: "cjs",
  jsx: "automatic",
  platform: "node",
  external: ["react", "react-dom", "react/jsx-runtime"],
  loader: { ".css": "empty", ".svg": "dataurl", ".png": "dataurl" },
  write: false,
  logLevel: "silent",
});
const replyModule = { exports: {} };
new Function("require", "module", "exports", compiled.outputFiles[0].text)(
  requireUi,
  replyModule,
  replyModule.exports,
);
const renderReply = (message) =>
  requireUi("react-dom/server").renderToStaticMarkup(
    requireUi("react").createElement(replyModule.exports.AssistantResponse, {
      event: {
        id: "reply",
        sessionId: "session",
        kind: "assistant_message",
        message,
        createdAt: "2026-12-02T00:00:00Z",
        payload: {},
      },
    }),
  );
const code = (text) => `<code class="gyro-response-inline-code">${text}</code>`;
for (const [message, expected] of [
  [
    "**1. Menu-bar popover (`scripts/check-workbench-ui.mjs`)**",
    `<strong><span>1. Menu-bar popover (</span>${code("scripts/check-workbench-ui.mjs")}<span>)</span></strong>`,
  ],
  ["- Run *only `pnpm test`* now", `<em><span>only </span>${code("pnpm test")}</em>`],
  ["Run _only `my_var`_ now", `<em><span>only </span>${code("my_var")}</em>`],
  ["## Fix **`a.ts`**", `<strong>${code("a.ts")}</strong>`],
  ["So ***`both`***", `<strong><em>${code("both")}</em></strong>`],
]) {
  const html = renderReply(message);
  assert.ok(html.includes(expected), `${message}\n${html}`);
}

// Question cards and Markdown artifacts render the same marks, and an answer
// sent back to the model carries none of them.
const renderUi = (name, props) =>
  requireUi("react-dom/server").renderToStaticMarkup(
    requireUi("react").createElement(replyModule.exports[name], props),
  );
for (const [text, expected, plain] of [
  ["**Run `pnpm test`** now", "<strong>Run <code>pnpm test</code></strong> now", "Run pnpm test now"],
  ["**Globs `src/*.ts` and `**`**", "<strong>Globs <code>src/*.ts</code> and <code>**</code></strong>", "Globs src/*.ts and **"],
  ["*only `a*b`*", "<em>only <code>a*b</code></em>", "only a*b"],
  ["***`both`***", "<strong><em><code>both</code></em></strong>", "both"],
  ["`**not bold**`", "<code>**not bold**</code>", "**not bold**"],
  ["2 * 3 * 4 and snake_case_name", "2 * 3 * 4 and snake_case_name", "2 * 3 * 4 and snake_case_name"],
  ["See [`a.ts`](/tmp/my_a_b.ts)", "See [<code>a.ts</code>](/tmp/my_a_b.ts)", "See [a.ts](/tmp/my_a_b.ts)"],
]) {
  assert.equal(renderUi("InlineMarkdown", { text }), expected, text);
  assert.equal(replyModule.exports.inlineMarkdownText(text), plain, text);
  const card = renderUi("ChatQuestionPopup", {
    request: {
      id: "question",
      questions: [{ title: text, options: [text, "Other"], details: [text] }],
    },
    onSend() {},
    onDismiss() {},
  });
  assert.equal(card.split(expected).length - 1, 3, `${text}\n${card}`);
  const artifact = renderUi("ArtifactContentRenderer", {
    kind: "canvas",
    format: "markdown",
    title: "Notes",
    content: `# ${text}\n\n${text}\n\n- ${text}\n\n> ${text}`,
  });
  for (const tag of ["h1", "p", "li", "blockquote"])
    assert.ok(
      artifact.includes(`<${tag}>${expected}</${tag}>`),
      `${tag}: ${text}\n${artifact}`,
    );
}

console.log(
  "Chat file link checks passed: media, documents, local paths, encoded names, nested parentheses, unsafe schemes, host marks, and code inside bold and italic.",
);

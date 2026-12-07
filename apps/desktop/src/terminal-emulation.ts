// Emulation details xterm 5 leaves to its host: modern character widths and
// replaying history into a process that is still running.
import type { IUnicodeVersionProvider, Terminal } from "@xterm/xterm";

const wideRanges: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f],
  [0x2e80, 0x303e],
  [0x3041, 0xa4cf],
  [0xa960, 0xa97c],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe10, 0xfe19],
  [0xfe30, 0xfe6f],
  [0xff01, 0xff60],
  [0xffe0, 0xffe6],
  [0x17000, 0x18cff],
  [0x1b000, 0x1b2ff],
  [0x20000, 0x3fffd],
];
const zeroWidth = /^[\p{Mn}\p{Me}\p{Cf}]$/u;
const emoji = /^\p{Emoji_Presentation}$/u;

function measure(codepoint: number): 0 | 1 | 2 {
  if (codepoint < 0x20 || (codepoint >= 0x7f && codepoint < 0xa0)) return 0;
  if (codepoint < 0x300) return 1;
  if (codepoint >= 0x1160 && codepoint <= 0x11ff) return 0;
  // Regional indicators pair up: two single cells make one flag.
  if (codepoint >= 0x1f1e6 && codepoint <= 0x1f1ff) return 1;
  const char = String.fromCodePoint(codepoint);
  if (zeroWidth.test(char)) return 0;
  if (emoji.test(char)) return 2;
  return wideRanges.some(([from, to]) => codepoint >= from && codepoint <= to)
    ? 2
    : 1;
}

const widths = new Map<number, 0 | 1 | 2>();
export function terminalCharacterWidth(codepoint: number): 0 | 1 | 2 {
  let width = widths.get(codepoint);
  if (width === undefined) {
    width = measure(codepoint);
    widths.set(codepoint, width);
  }
  return width;
}

/**
 * xterm's built-in Unicode 6 table gives emoji one cell. Every current TUI
 * counts two, so borders and cursors drift on any line containing one.
 */
export const modernUnicode: IUnicodeVersionProvider = {
  version: "gyro",
  wcwidth: terminalCharacterWidth,
  // Same packing as xterm's UnicodeService: state << 3 | width << 1 | join.
  charProperties(codepoint, preceding) {
    let width: number = terminalCharacterWidth(codepoint);
    const precedingWidth = (preceding >> 1) & 3;
    const join = width === 0 && precedingWidth > 0;
    if (join) width = precedingWidth;
    return (width << 1) | (join ? 1 : 0);
  },
};

/** What a pane's previous renderer had already handled for one process run. */
type ReplayState = {
  generation: string;
  end: number;
  modes: Map<number, boolean>;
};
const replayStates = new Map<string, ReplayState>();

/** Replies xterm generates itself: DA, DSR/CPR, DECRPM, focus, OSC, DCS. */
const protocolReply =
  /^(?:\x1b\[[?>]?[\d;]*(?:c|n|R|\$y)|\x1b\[[IO]|\x1b\][\s\S]*(?:\x07|\x1b\\)|\x1bP[\s\S]*\x1b\\)+$/;
export function isTerminalProtocolReply(data: string) {
  return protocolReply.test(data);
}

/** Track DEC private modes so they outlive the bounded output history. */
export function trackTerminalModes(
  terminal: Terminal,
  modes: Map<number, boolean>,
) {
  const handlers = (["h", "l"] as const).map((final) =>
    terminal.parser.registerCsiHandler({ prefix: "?", final }, (params) => {
      for (const param of params) {
        // 2026 only brackets one frame; restoring it would freeze nothing useful.
        if (typeof param === "number" && param !== 2026)
          modes.set(param, final === "h");
      }
      return false;
    }),
  );
  return () => handlers.forEach((handler) => handler.dispose());
}

export function rememberTerminalReplay(paneId: string, state: ReplayState) {
  replayStates.delete(paneId);
  replayStates.set(paneId, state);
  // Closed panes have no hook here; keep only a bounded recent set.
  if (replayStates.size > 64) {
    const oldest = replayStates.keys().next().value;
    if (oldest !== undefined) replayStates.delete(oldest);
  }
}

export function terminalReplayFor(paneId: string, generation?: string) {
  const state = replayStates.get(paneId);
  return state && state.generation === generation ? state : undefined;
}

/** Re-enter modes whose own sequence has scrolled out of the history. */
export function terminalModePrefix(
  modes: ReadonlyMap<number, boolean>,
  history: string,
) {
  const seen = new Set<number>();
  for (const match of history.matchAll(/\x1b\[\?([\d;]+)[hl]/g))
    for (const mode of match[1]!.split(";")) seen.add(Number(mode));
  return [...modes]
    .filter(([mode]) => !seen.has(mode))
    .map(([mode, on]) => `\x1b[?${mode}${on ? "h" : "l"}`)
    .join("");
}

// Every symbol the UI draws, in a Unicode set and an ASCII set. Some fonts have
// no glyph for these symbols, and some terminals draw them 2 cells wide (their
// East Asian Width is "Ambiguous"), which breaks the layout. With --ascii, or
// "ascii": true in the config, honk draws only ASCII.
//
// This is the only file in src/ui/ that may hold a character outside ASCII.
// glyphs.test.ts checks that.

import type { BorderCharacters } from "@opentui/core";

export interface Glyphs {
  /** Connection status in the status bar and the sidebar: connected (green). */
  statusOn: string;
  /**
   * A server honk stopped retrying (red). Not an X: buffer rows under the mouse
   * show the close mark in the same column. The ASCII "!" is also the badge of
   * a mention, in the same column, but only on buffer rows: a server header has no badge.
   */
  statusError: string;
  statusConnecting: string;
  statusOff: string;
  /**
   * At the end of the Pinned header in the sidebar, and the pin mark of a pinned row
   * under the mouse. ASCII has "*" as statusOn, so not that.
   */
  pinned: string;
  /** The pin mark of a row under the mouse that is not pinned: a click pins it. */
  unpinned: string;
  /** Marks the selected row in the sidebar and the omnibox. */
  selectedRow: string;
  /** Labels of join, part and system lines in the chat. */
  join: string;
  part: string;
  system: string;
  /**
   * Before the nick of a bot on its Lines (#378); the user list lists bots under their own header instead. U+FE0E asks for the
   * plain glyph: a font without one draws the gear as a color emoji, two cells wide, and
   * the space after it gives that emoji room, so it does not cover the nick.
   */
  bot: string;
  /** Repeated to draw the "new" divider. */
  rule: string;
  /** Ends a cut name or label. */
  ellipsis: string;
  /** Between the channel name and the topic. */
  topicSeparator: string;
  /** Before the input in the chat and the omnibox. */
  prompt: string;
  /** The keys that switch buffers, in the status bar hints. */
  upDown: string;
  /** The close mark of a sidebar row under the mouse. */
  close: string;
  /**
   * In place of a server's status under the mouse, when a click connects it: it is
   * disconnected, or honk stopped retrying it.
   */
  reconnect: string;
  /**
   * The shades of the welcome screen's logo, one character per row from top to bottom:
   * darker to lighter, as in the art of an NFO file.
   */
  logoShades: string;
  /** The corners and sides of the welcome screen's frame. */
  frame: Pick<BorderCharacters, "topLeft" | "topRight" | "bottomLeft" | "bottomRight" | "horizontal" | "vertical">;
  /** The characters of box borders. Undefined draws the box's `borderStyle`. */
  border: BorderCharacters | undefined;
  /**
   * Whether scrollbars show. OpenTUI draws the thumb with block characters
   * (U+2584, U+2588) and has no option for other ones, so ASCII hides it.
   */
  scrollbar: boolean;
  /**
   * Whether Tab completes a ":" word to an emoji (see completion.ts). A terminal that
   * draws only ASCII would show the emoji as boxes, so ASCII turns it off.
   */
  emoji: boolean;
}

export const UNICODE_GLYPHS: Readonly<Glyphs> = {
  statusOn: "●",
  statusError: "⊘",
  statusConnecting: "◐",
  statusOff: "○",
  pinned: "★",
  unpinned: "☆",
  selectedRow: "▎",
  join: "→",
  part: "←",
  system: "·",
  bot: "⚙\uFE0E ",
  rule: "─",
  ellipsis: "…",
  topicSeparator: "—",
  prompt: "❯",
  upDown: "↑/↓",
  close: "×",
  reconnect: "↻",
  logoShades: "██▓▓▒░",
  frame: { topLeft: "┌", topRight: "┐", bottomLeft: "└", bottomRight: "┘", horizontal: "─", vertical: "│" },
  border: undefined,
  scrollbar: true,
  emoji: true,
};

const ASCII_BORDER: BorderCharacters = {
  topLeft: "+",
  topRight: "+",
  bottomLeft: "+",
  bottomRight: "+",
  horizontal: "-",
  vertical: "|",
  topT: "+",
  bottomT: "+",
  leftT: "+",
  rightT: "+",
  cross: "+",
};

export const ASCII_GLYPHS: Readonly<Glyphs> = {
  statusOn: "*",
  statusError: "!",
  statusConnecting: "~",
  statusOff: "o",
  pinned: "+",
  unpinned: "-",
  selectedRow: ">",
  // The nick column is right-aligned, so 2 characters fit.
  join: "->",
  part: "<-",
  system: "-",
  bot: "[b]",
  rule: "-",
  ellipsis: "...",
  topicSeparator: "-",
  prompt: ">",
  upDown: "Up/Down",
  close: "x",
  reconnect: "r",
  logoShades: "######",
  frame: ASCII_BORDER,
  border: ASCII_BORDER,
  scrollbar: false,
  emoji: false,
};

// The symbols in use. Components read this object directly. applyGlyphs copies
// the other set into it, as applyTheme does for colors.
export const glyphs: Glyphs = { ...UNICODE_GLYPHS };

export function applyGlyphs(ascii: boolean): void {
  Object.assign(glyphs, ascii ? ASCII_GLYPHS : UNICODE_GLYPHS);
}

/**
 * Whether to draw ASCII. The config ("ascii" or --ascii, --no-ascii) decides
 * when it is set. Otherwise ASCII is on only for a terminal that likely can't
 * draw the symbols: TERM is "dumb" or "linux" (the Linux console). The locale
 * is no help: it describes honk's environment, not the terminal. A container
 * with no LANG, or LC_ALL=C in .bashrc, usually runs in a terminal that draws
 * Unicode fine.
 */
export function wantsAscii(
  setting: boolean | undefined,
  env: Record<string, string | undefined>,
): boolean {
  if (setting !== undefined) return setting;
  return env.TERM === "dumb" || env.TERM === "linux";
}

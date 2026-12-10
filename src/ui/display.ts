import { measureEditText, type BorderSides, type BorderStyle, type ScrollBoxRenderable, type WidthMethod } from "@opentui/core";
import { createContext, useContext } from "react";
import { theme } from "../theme.ts";
import type { BufferState, ConnectionStatus, Density, ServerState, StoreSnapshot } from "../types.ts";
import { plainLine } from "../safeText.ts";
import { isPersonal } from "../irc/names.ts";
import { firstBot } from "../irc/userList.ts";
import { glyphs } from "./glyphs.ts";
import { COMPACT_BELOW_ROWS } from "../settings.ts";

/** Whether the headers, the input bar and the status bar drop their padding, from the "density" key. */
export function isCompact(density: Density, rows: number): boolean {
  return density === "compact" || (density === "auto" && rows < COMPACT_BELOW_ROWS);
}

/** True when the screen is compact. App sets it from the screen height and the "density" key. */
export const Compact = createContext(false);

const COMFORTABLE_BAR = { height: 3, paddingTop: 1, paddingBottom: 1 };
const COMPACT_BAR = { height: 1, paddingTop: 0, paddingBottom: 0 };

/**
 * The size of the three top headers (sidebar, chat, user list), the input bar and the
 * status bar. The headers use the same one, so they line up as one bar: a row of
 * padding, the text, a row of padding, or only the text on a compact screen (#37).
 *
 *   const bar = useBarRows();
 *   return <box {...bar} paddingLeft={2}>...</box>;
 */
export function useBarRows(): typeof COMFORTABLE_BAR {
  return useContext(Compact) ? COMPACT_BAR : COMFORTABLE_BAR;
}

/** Scrolls a search hit's row a third of the way down, with the Lines before it above. */
export function scrollHitIntoView(sb: ScrollBoxRenderable, childId: string): void {
  sb.scrollChildIntoView(childId, { align: "start", inset: Math.floor(sb.viewport.height / 3) });
}

const graphemes = new Intl.Segmenter();
const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;
/** Control characters, except the tab: <text> draws a tab as 2 cells. */
const CONTROLS = /^[\x00-\x08\x0a-\x1f\x7f-\x9f]+$/;
/** Each grapheme the server sends adds an entry, so start over past this many. */
const MAX_CACHED_WIDTHS = 4096;

/**
 * How the renderer counts the cells of a grapheme. It depends on the terminal:
 * a ZWJ family emoji takes 2 cells with "unicode" (Ghostty, kitty, iTerm2) and 8
 * with "wcwidth" (Terminal.app, Alacritty, tmux before 3.6). `App` sets it from
 * the renderer.
 */
let widthMethod: WidthMethod = "unicode";
const graphemeWidths = new Map<string, number>();

/**
 * Measures from now on as the renderer does with `method`. Returns true when the
 * method changed, so text measured before must be measured again.
 */
export function setWidthMethod(method: WidthMethod): boolean {
  if (method === widthMethod) return false;
  widthMethod = method;
  graphemeWidths.clear();
  return true;
}

function graphemeWidth(grapheme: string): number {
  let width = graphemeWidths.get(grapheme);
  if (width === undefined) {
    // <text> hides control characters, but measureEditText shows them as "^X".
    width = CONTROLS.test(grapheme) ? 0 : measureEditText(grapheme, { widthMethod });
    if (graphemeWidths.size >= MAX_CACHED_WIDTHS) graphemeWidths.clear();
    graphemeWidths.set(grapheme, width);
  }
  return width;
}

/** The terminal cells that `str` takes, counted as the renderer counts them. */
export function cellWidth(str: string): number {
  if (PRINTABLE_ASCII.test(str)) return str.length;
  let width = 0;
  for (const { segment } of graphemes.segment(str)) width += graphemeWidth(segment);
  return width;
}

/**
 * The index in `str` of the grapheme that covers cell `col` (counted from 0),
 * or -1 when `str` ends before that cell. In "日本" cells 0 and 1 are "日"
 * (index 0), and cells 2 and 3 are "本" (index 1).
 */
export function indexAtCell(str: string, col: number): number {
  if (col < 0) return -1;
  if (PRINTABLE_ASCII.test(str)) return col < str.length ? col : -1;
  let width = 0;
  for (const { segment, index } of graphemes.segment(str)) {
    width += graphemeWidth(segment);
    if (col < width) return index;
  }
  return -1;
}

/**
 * The rows `text` takes in a word wrap `width` cells wide that breaks at spaces and
 * line breaks, and cuts a word longer than a row between its characters. OpenTUI's word
 * wrap also breaks after a hyphen, so it never needs more rows than this: a layout that
 * counts on this many always fits.
 *
 *   wrappedRows("one two three", 10) -> 2   ("one two", "three")
 *   wrappedRows("a\nb", 10)          -> 2
 */
export function wrappedRows(text: string, width: number): number {
  return text.split("\n").reduce((n, line) => n + lineRows(line, width), 0);
}

/** wrappedRows for a line with no line break. Every space counts, at a row's start too. */
function lineRows(line: string, width: number): number {
  let rows = 1;
  let used = 0;
  for (const [i, word] of line.split(" ").entries()) {
    const w = cellWidth(word);
    if (used > 0 && used + 1 + w > width) {
      // The row ends at this space.
      rows++;
      used = 0;
    } else if (i > 0) {
      used++;
    }
    if (used + w <= width) {
      used += w;
      continue;
    }
    // Longer than the row: cut it between characters. A 2-cell character never splits,
    // so a row can hold a cell less than its width.
    for (const { segment } of graphemes.segment(word)) {
      const g = cellWidth(segment);
      if (used > 0 && used + g > width) {
        rows++;
        used = 0;
      }
      used += g;
    }
  }
  return rows;
}

/**
 * Cuts `str` to at most `max` terminal cells, with `glyphs.ellipsis` at the end
 * when it cuts: "abcde…", or "abc..." with --ascii for `max` 6.
 * It measures cells, not UTF-16 code units: "田中さん" is 4 code units and 8 cells.
 * It cuts between graphemes, so an emoji with a skin tone or a ZWJ stays whole.
 * When a wide character does not fit, the result can be one cell short of `max`.
 * When `max` has no room for the whole ellipsis, the result is the part of it
 * that fits: ".." for `max` 2 with --ascii.
 */
export function truncate(str: string, max: number): string {
  if (max <= 0) return "";
  if (PRINTABLE_ASCII.test(str) && str.length <= max) return str;
  const marker = glyphs.ellipsis;
  const markerWidth = cellWidth(marker);
  // Both ellipsis glyphs are 1 cell or plain ASCII, so slicing cuts by cells.
  const cut = (end: number) =>
    markerWidth > max ? marker.slice(0, max) : `${str.slice(0, end)}${marker}`;
  if (PRINTABLE_ASCII.test(str)) return cut(max - markerWidth);
  // Where the text ends if it gets cut: the most that fits before the ellipsis.
  let cutAt = -1;
  let width = 0;
  for (const { segment, index } of graphemes.segment(str)) {
    width += graphemeWidth(segment);
    if (cutAt < 0 && width > max - markerWidth) cutAt = index;
    if (width > max) return cut(cutAt);
  }
  return str;
}

export function statusIndicator(status: ConnectionStatus): { glyph: string; color: string } {
  switch (status) {
    case "connected":
      return { glyph: glyphs.statusOn, color: theme.green };
    case "connecting":
    case "reconnecting":
      return { glyph: glyphs.statusConnecting, color: theme.yellow };
    case "error":
      return { glyph: glyphs.statusError, color: theme.red };
    default:
      return { glyph: glyphs.statusOff, color: theme.fgMuted };
  }
}

export function bufferDisplayName(buf: BufferState): string {
  return buf.kind === "dm" ? `@${buf.name}` : buf.name;
}

/**
 * The names of the buffers with a mention or a DM you have not read (hasMention), on
 * every server, as the sidebar shows them: "#honk", "@alice", and a server's *status
 * by the server's name. A name that waits on two servers gets the server's name too.
 * The buffer on screen counts. The terminal title counts them, and the program status
 * lists them.
 *
 *   #honk on Libera, #honk on OFTC, @alice on OFTC -> ["#honk (Libera)", "#honk (OFTC)", "@alice"]
 *
 * Names come from the network, so they go through plainLine. One with nothing left
 * shows as "?", so a channel named only with control characters still counts.
 */
export function waitingBuffers(snapshot: Pick<StoreSnapshot, "servers">): string[] {
  const waiting: { name: string; server: string }[] = [];
  for (const s of snapshot.servers) {
    for (const buf of Object.values(s.buffers)) {
      if (!buf.hasMention) continue;
      const name = plainLine(buf.kind === "status" ? s.name : buf.name).trim() || "?";
      waiting.push({ name: buf.kind === "dm" ? `@${name}` : name, server: s.name });
    }
  }
  const servers = new Map<string, Set<string>>();
  for (const w of waiting) servers.set(w.name, (servers.get(w.name) ?? new Set()).add(w.server));
  return waiting.map((w) => (servers.get(w.name)!.size > 1 ? `${w.name} (${w.server})` : w.name));
}

/** The label of a notice in the nick column, such as "-NickServ-". */
export function noticeLabel(from: string | undefined): string {
  return `-${from ?? "notice"}-`;
}

/** The mark before the nick of a bot on its Lines (#378), or "": the gear, U+FE0E and a space ("[b]" in ASCII). See Glyphs.bot. */
export function botMark(m: { bot?: boolean }): string {
  return m.bot ? glyphs.bot : "";
}

/**
 * What follows the name of a Relayed line in the nick column, dimmed: "@" and its
 * Bridge bot, such as "@d" in "alice@d" (#769). "" for any other Line.
 */
export function relaySuffix(m: { relay?: { bot: string } }): string {
  return m.relay ? `@${m.relay.bot}` : "";
}

/** The cells a nick gets in `width` cells after `mark` (see botMark), at least 1. */
export function nickRoomAfter(mark: string, width: number): number {
  return Math.max(1, width - cellWidth(mark));
}

/**
 * Whether a buffer's badge marks a mention: it is drawn filled, so it does not rely on
 * color alone. Every line of a DM counts as one, and its "@" already says it is a DM,
 * so a DM's count is not marked, nor a DCC chat's ("=bob"). A DM's mention with no unread line is, as "!".
 */
export function marksMention(buf: Pick<BufferState, "kind" | "hasMention" | "unread">): boolean {
  return buf.hasMention && (!isPersonal(buf.kind) || buf.unread === 0);
}

/**
 * The badge of a buffer: its unread count ("99+" past 99), with a space on each side.
 * A badge that marks a mention is drawn filled, and the spaces make it a pill; on
 * the others they keep every count in the same column. A mention with no unread
 * line, such as a kick of you, is "!". "" when there is neither.
 *
 *   unreadBadge(3, false) -> " 3 "    unreadBadge(150, true) -> " 99+ "    unreadBadge(0, true) -> " ! "
 */
export function unreadBadge(unread: number, mention: boolean): string {
  const count = unread > 99 ? "99+" : unread > 0 ? String(unread) : "";
  const text = mention ? count || "!" : count;
  return text ? ` ${text} ` : "";
}

/** The widest badge, " 99+ ". */
export const WIDEST_BADGE = unreadBadge(100, false);

/** A buffer's badge as it is drawn. See BadgeText. */
export interface BufferBadge {
  text: string;
  /** Red for a mention (in a DM too), the accent color for other unread lines. */
  color: string;
  /** Drawn filled, as a pill: a mention outside a DM (see marksMention). */
  filled: boolean;
}

/** The badge of `buf`, or undefined when it has none. The sidebar and the omnibox both draw it. */
export function bufferBadge(buf: Pick<BufferState, "kind" | "hasMention" | "unread">): BufferBadge | undefined {
  const filled = marksMention(buf);
  const text = unreadBadge(buf.unread, filled);
  return text ? { text, filled, color: buf.hasMention ? theme.red : theme.accent } : undefined;
}

/**
 * The colors of a text input. Set the focused ones too: the input copies them once,
 * when it is created.
 */
export function inputColors() {
  return {
    backgroundColor: theme.bgInput,
    focusedBackgroundColor: theme.bgInput,
    textColor: theme.fgBright,
    focusedTextColor: theme.fgBright,
    placeholderColor: theme.fgMuted,
  };
}

/**
 * The border of a box: spread it into every bordered box instead of setting
 * `border` and `borderStyle` by hand. In ASCII mode it swaps the style's lines for
 * ASCII ones. A test in glyphs.test.ts checks that src/ui sets no border by hand.
 * Keep a box's style the same while it is on screen: OpenTUI drops the custom
 * characters when `borderStyle` changes, and React does not set them again.
 */
export function borderProps(style: BorderStyle, sides: boolean | BorderSides[] = true) {
  return { border: sides, borderStyle: style, customBorderChars: glyphs.border };
}

export function scrollboxStyle(bg: string) {
  return {
    rootOptions: { backgroundColor: bg },
    viewportOptions: { backgroundColor: bg },
    contentOptions: { backgroundColor: bg },
    scrollbarOptions: {
      // Any `visible` value turns off showing the scrollbar only when the
      // content is longer than the box, so pass it only to hide the scrollbar.
      ...(!glyphs.scrollbar && { visible: false }),
      showArrows: false,
      trackOptions: { foregroundColor: theme.gutter, backgroundColor: bg },
    },
  };
}

/**
 * What shows after a server's name: the config's "via", else the host when the
 * username names a soju network ("goose/libera"), else the Bouncer the last
 * connection went through ("soju", "ZNC"). Undefined: a direct connection.
 */
export function serverVia(server: Pick<ServerState, "config" | "bouncer">): string | undefined {
  const { config } = server;
  return config.via || (config.username?.includes("/") ? config.host : undefined) || server.bouncer;
}

/**
 * The user count of a channel's title bar: "3 users", or "2 users, 1 bot" when some are
 * bots, as the USERS and BOTS headers of the user list count them (#378).
 */
export function usersCount(users: readonly { bot?: boolean }[]): string {
  const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const people = firstBot(users);
  const bots = users.length - people;
  return bots === 0 ? count(people, "user") : `${count(people, "user")}, ${count(bots, "bot")}`;
}

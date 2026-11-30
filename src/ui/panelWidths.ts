import { NICK_COL_MIN } from "../config.ts";
import type { ChatMessage } from "../types.ts";
import { cellWidth, noticeLabel } from "./display.ts";
import { chatTimeWidth } from "./timeFormat.ts";

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * The cells of the nick column in the chat: the longest label of a message or a
 * notice ("-NickServ-"), between NICK_COL_MIN and `max`. Events such as joins
 * don't count: their label is one symbol.
 */
export function nickColumnWidth(messages: readonly ChatMessage[], max: number): number {
  let longest = 0;
  for (const m of messages) {
    if (m.kind === "message" && m.from) longest = Math.max(longest, cellWidth(m.from));
    else if (m.kind === "notice") longest = Math.max(longest, cellWidth(noticeLabel(m.from)));
  }
  return clamp(longest, NICK_COL_MIN, max);
}

/** The Lines that measureNickColumn measured last, and the width they gave. */
export interface NickMeasure {
  messages: readonly ChatMessage[];
  width: number;
}

/**
 * The nick column width of `messages`, measuring only the Lines added since
 * `prev`. A width only grows while a buffer is on screen, so `prev.width` stays
 * even when its Lines leave. The fast path takes the Lines after `prev`'s last
 * Line as the new ones. It holds when the Lines before that one are `prev`'s,
 * less some trimmed from the front: the count before it and the first Line
 * match. Otherwise, such as when older Lines are loaded in front or a history
 * Line goes in the middle, all Lines are measured again.
 *
 *   prev: 5000 lines, width 12; messages: the same 5000 lines + "bob"
 *   -> width 12, after one cellWidth call
 */
export function measureNickColumn(
  prev: NickMeasure | null,
  messages: readonly ChatMessage[],
  max: number,
): NickMeasure {
  const lastId = prev?.messages.at(-1)?.id;
  const at = lastId === undefined ? -1 : messages.findLastIndex((m) => m.id === lastId);
  // How many Lines went from the front, if only that happened before the last Line.
  const trimmed = prev ? prev.messages.length - 1 - at : -1;
  if (prev && at >= 0 && trimmed >= 0 && prev.messages[trimmed]?.id === messages[0]?.id) {
    return { messages, width: Math.max(prev.width, nickColumnWidth(messages.slice(at + 1), max)) };
  }
  return { messages, width: nickColumnWidth(messages, max) };
}

/**
 * The nick column of `width` cells, made smaller when the time (in the format
 * in use) and the nick would take more than half of a chat pane `paneWidth`
 * cells wide, so the text keeps room. Never less than NICK_COL_MIN.
 */
export function nickColumnInPane(width: number, paneWidth: number): number {
  return clamp(Math.floor(paneWidth / 2) - chatTimeWidth(), NICK_COL_MIN, width);
}

/**
 * The cells of a Line's text in a chat pane `paneWidth` cells wide, with a nick
 * column of `nickWidth`: the pane less MessageRow's padding (1 each side), the time
 * and nick columns, the gutter (a space, the line, a space), and a scrollbar.
 */
export function chatBodyRoom(paneWidth: number, nickWidth: number): number {
  return paneWidth - 2 - chatTimeWidth() - nickWidth - 3 - SCROLLBAR;
}

/**
 * The narrowest sidebar and user list that panelLayout shrinks them to. Sidebar.tsx and
 * Nicklist.tsx measure the widths they want (sidebarWidth, nicklistWidth).
 */
export const SIDEBAR_MIN = 16;
export const NICKLIST_MIN = 12;
/** A scrollbar takes one column of a panel when its list is longer than the panel. */
export const SCROLLBAR = 1;

/** The chat pane never gets fewer columns than this while a panel is open. */
export const CHAT_MIN = 40;

/** The panels to show and the widths they want. A missing panel is off. */
export interface WantedPanels {
  sidebar?: number;
  nicklist?: number;
}

/** Whether a terminal `width` columns wide has room for the chat and panels of these widths. */
export function panelsFit(width: number, ...panels: number[]): boolean {
  return width - panels.reduce((sum, p) => sum + p, 0) >= CHAT_MIN;
}

/** Columns of each pane. A panel with 0 is hidden. */
export interface PanelLayout {
  sidebar: number;
  nicklist: number;
  chat: number;
}

/**
 * Splits a terminal `width` columns wide between the panels and the chat. The
 * chat keeps CHAT_MIN columns: the user list shrinks first, then the sidebar,
 * each down to its minimum. When that is not enough, the user list is hidden,
 * then the sidebar.
 */
export function panelLayout(width: number, wanted: WantedPanels): PanelLayout {
  let sidebar = wanted.sidebar ?? 0;
  let nicklist = wanted.nicklist ?? 0;
  let over = sidebar + nicklist - (width - CHAT_MIN);
  const shrink = (size: number, min: number) => {
    const cut = Math.max(0, Math.min(over, size - min));
    over -= cut;
    return size - cut;
  };
  nicklist = shrink(nicklist, NICKLIST_MIN);
  sidebar = shrink(sidebar, SIDEBAR_MIN);
  if (over > 0) {
    if (wanted.nicklist !== undefined) return panelLayout(width, { sidebar: wanted.sidebar });
    return { sidebar: 0, nicklist: 0, chat: width };
  }
  return { sidebar, nicklist, chat: width - sidebar - nicklist };
}

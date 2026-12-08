/**
 * How the Mentions list (#707) looks in the omnibox. IrcManager.mentions builds the rows;
 * this turns them into omnibox rows and filters them by what you type.
 *
 *   Mentions (3 unread)
 *   > 14:02  #rust  alice: goose, did the borrow fix land?
 *     13:40  #honk  bob: goose ping
 *     09:15  dave  (4) are you around?
 *     ──── read ────
 *     Dec 7 18:22  #rust  carol: thanks goose
 */

import type { MentionList, MentionRow } from "../irc/mentions.ts";
import { matchLabel } from "./fuzzy.ts";
import { glyphs } from "./glyphs.ts";
import { hitTime, whoPrefix } from "./logSearch.ts";
import type { OmniboxItem } from "./menus.ts";

/** The omnibox row id of the divider between unread and read rows. */
export const READ_DIVIDER_ID = "mentions-read";

/**
 * A row's text: "14:02  #rust  alice: goose, hi". A DM row shows its count before its
 * newest line, a /me shows as "* alice waves", and a kick says it all in its text.
 */
function mentionLabel(row: MentionRow, now: Date): string {
  return `${hitTime(row.time, now)}  ${mentionText(row)}`;
}

/** A row's text after its time: what typing matches. "#rust  alice: goose, hi". */
function mentionText(row: MentionRow): string {
  const who = row.kind === "dm" ? `(${row.count ?? 1}) ` : row.lineKind === "kick" ? "" : whoPrefix(row.lineKind, row.nick);
  return `${row.buffer}  ${who}${row.text}`;
}

export interface MentionView {
  items: OmniboxItem[];
  /** Above the rows: "Mentions (3 unread)", and the list's note. */
  header: string[];
  /** Shown when no row is left. */
  empty: string;
}

/**
 * The omnibox rows of `list`: the unread ones, the divider, then the read ones. Typing
 * keeps the rows whose Buffer, nick and text match, as the main mode matches: "rust ali"
 * keeps alice's Mentions in #rust. The time is not matched. `serverName` names a row's
 * Server, when there is more than one.
 */
export function mentionView(
  list: MentionList,
  query: string,
  now: Date,
  serverName: (serverId: string) => string | undefined,
  onOpen: (row: MentionRow) => void,
): MentionView {
  const q = query.trim();
  const unread: OmniboxItem[] = [];
  const read: OmniboxItem[] = [];
  for (const row of list.rows) {
    const label = mentionLabel(row, now);
    // Not the time: "13" would find every row from 13:00 to 13:59.
    const text = mentionText(row);
    // The Server's name too, as the other modes match it: "rust beta" finds #rust on beta.
    const server = serverName(row.serverId);
    const match = q ? matchLabel(q, text, server) : null;
    if (q && !match) continue;
    const offset = label.length - text.length;
    (row.unread ? unread : read).push({
      id: row.id,
      label,
      highlights: match?.positions.map((p) => p + offset),
      detail: server,
      onSelect: () => onOpen(row),
    });
  }
  const unreadCount = list.rows.filter((r) => r.unread).length;
  const divider: OmniboxItem = {
    id: READ_DIVIDER_ID,
    label: `${glyphs.rule.repeat(4)} read ${glyphs.rule.repeat(4)}`,
    divider: true,
    onSelect: () => {},
  };
  return {
    items: unread.length && read.length ? [...unread, divider, ...read] : [...unread, ...read],
    header: [`Mentions (${unreadCount} unread)`, ...(list.note ? [list.note] : [])],
    empty: list.rows.length ? "No mentions match" : "No mentions yet",
  };
}

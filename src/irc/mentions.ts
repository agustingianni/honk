/**
 * The Mentions list (#707): your Mentions across all Servers, and your DMs with unread
 * lines, so you can find what named you and jump to it. IrcManager.mentions builds it;
 * the omnibox only draws the rows, as a later Client of ADR 0008 can.
 *
 * Which ones are unread comes from each Buffer's badge and divider, which its read
 * marker set. Nothing new is stored: you read a Mention by opening its Buffer.
 *
 *   unread, newest first:  #rust  alice: goose, did the borrow fix land?
 *                          dave   are you around? (4)
 *   read, newest first:    #honk  carol: thanks goose     (the last 7 days)
 */

import type { MentionLine } from "../log/mentions.ts";
import { stripIrcFormatting } from "../notify.ts";
import type { BufferState, ChatMessage } from "../types.ts";
import { hasBadge } from "./buffers.ts";
import { selfKickText } from "./eventText.ts";
import { isReadableLine } from "./readMarker.ts";

/** Read Mentions go back this far. */
export const MENTION_DAYS = 7;
/** The most rows the list shows. */
export const MENTION_ROWS = 200;
/** Shown under the list when honk keeps no Log. */
export const NO_LOG_NOTE = "older mentions need the Log";

export interface MentionRow {
  /** Unique in the list, and the same each time it opens, so a row can stay selected. */
  id: string;
  serverId: string;
  /** The Buffer's name, such as "#rust" or "dave". */
  buffer: string;
  /** "channel": one Mention. "dm": a DM with unread lines, shown by its newest one. */
  kind: "channel" | "dm";
  /** "message", "action", "notice", "topic", or "kick" (a kick of you). */
  lineKind: string;
  /** Unix ms. */
  time: number;
  /** Who wrote it, or who kicked you. */
  nick: string;
  /** The text without formatting. A kick: "bob kicked you from #honk (spam)". */
  text: string;
  unread: boolean;
  /** A DM row: its unread lines. */
  count?: number;
  /** The Line on screen in its open Buffer, when it is there. */
  lineId?: string;
  /** The Line's row id in the Log, for one only the Log has. */
  logId?: number;
}

export interface MentionList {
  /** Unread rows first, then read ones, each newest first. */
  rows: MentionRow[];
  /** A line to show under the rows, such as NO_LOG_NOTE. */
  note?: string;
}

/** True if `m` is a Mention someone else made in a channel: a line that names you, or a kick of you. */
export function isMentionLine(m: ChatMessage): boolean {
  return m.isMention === true && !m.isSelf && m.redactedBy === undefined;
}

/**
 * The ids of a channel's unread Mentions: the ones at or after its divider. With no
 * divider but a mention mark (a kick of you, or a bot's Mention with countBotUnread
 * false), its newest Mention. None when it has no badge.
 *
 *   divider on bob's line: [alice "goose: hi", bob "hey", carol "goose?"] -> carol's
 */
export function unreadMentionIds(buf: BufferState): Set<string> {
  const ids = new Set<string>();
  const from = dividerIndex(buf);
  if (from === undefined) return ids;
  if (from === -1) {
    if (!buf.hasMention) return ids;
    const newest = buf.messages.findLast(isMentionLine);
    if (newest) ids.add(newest.id);
    return ids;
  }
  for (let i = from; i < buf.messages.length; i++) if (isMentionLine(buf.messages[i]!)) ids.add(buf.messages[i]!.id);
  return ids;
}

/**
 * Where a Buffer's unread lines start: the index of its divider's line, -1 when it has
 * a badge but that line is not in memory (or it has only a mention mark), undefined with
 * no badge.
 */
function dividerIndex(buf: BufferState): number | undefined {
  if (!hasBadge(buf)) return undefined;
  return buf.firstUnreadId ? buf.messages.findIndex((m) => m.id === buf.firstUnreadId) : -1;
}

/** A row for a read Mention only the Log has. A kick reads as it does on screen. */
export function logRow(line: MentionLine): MentionRow {
  return {
    id: `log-${line.id}`,
    serverId: line.serverId,
    buffer: line.buffer,
    kind: "channel",
    lineKind: line.kind,
    time: line.time,
    nick: line.nick,
    text: line.kind === "kick" ? selfKickText(line.nick, line.buffer, line.text || undefined) : line.text,
    unread: false,
    logId: line.id,
  };
}

/** A row for Mention `m` in channel `buf`. */
export function channelRow(serverId: string, buf: BufferState, m: ChatMessage, unread: boolean): MentionRow {
  return {
    id: `line-${serverId}-${m.id}`,
    serverId,
    buffer: buf.name,
    kind: "channel",
    lineKind: m.kind === "error" ? "kick" : m.kind,
    time: m.timestamp,
    nick: m.from ?? "",
    text: stripIrcFormatting(m.text),
    unread,
    lineId: m.id,
    ...(m.logId !== undefined && { logId: m.logId }),
  };
}

/**
 * The row of a DM with unread lines: its newest unread line from the other person, and
 * how many there are. Undefined when the DM has no badge.
 */
export function dmRow(serverId: string, buf: BufferState): MentionRow | undefined {
  const from = dividerIndex(buf);
  if (from === undefined) return undefined;
  // With no divider, only a mention mark: its newest line.
  const unread = buf.messages.slice(from === -1 ? buf.messages.length - 1 : from).filter(isReadableLine);
  const newest = from === -1 ? buf.messages.findLast(isReadableLine) : unread.at(-1);
  if (!newest) return undefined;
  return {
    id: `dm-${serverId}-${buf.name}`,
    serverId,
    buffer: buf.name,
    kind: "dm",
    lineKind: newest.kind,
    time: newest.timestamp,
    nick: newest.from ?? buf.name,
    text: stripIrcFormatting(newest.text),
    unread: true,
    count: buf.unread || Math.max(1, unread.length),
    lineId: newest.id,
  };
}

/** Newest first; the same time keeps the order they came in. */
export function newestFirst(a: MentionRow, b: MentionRow): number {
  return b.time - a.time;
}

/**
 * The Mentions in channels that the Log keeps, newest first, for the Mentions list
 * (#707). IrcManager.mentions adds what only memory knows: which ones are unread, and the
 * DMs. A DM row of the Log is left out: before schema 9 every DM line had `mention = 1`.
 */

import type { Database } from "bun:sqlite";
import { IS_CHAT, plainOf } from "./schema.ts";

/** A Mention the Log keeps: a Chat line that names you, or a kick of you. */
export interface MentionLine {
  /** The Line's row id, for `Log.context`. */
  id: number;
  /** Unix ms. */
  time: number;
  serverId: string;
  /** The Buffer's name as last seen, such as "#Rust". */
  buffer: string;
  /** "message", "action", "notice", "topic", or "kick". */
  kind: string;
  /** Who wrote it, or who kicked you. */
  nick: string;
  /** The text without formatting. The reason, for a kick. */
  text: string;
  /** The server's id of the Line, if it had one: to match its copy in memory. */
  msgid: string | null;
}

/**
 * Up to `limit` Mentions in channels from `since` (Unix ms) on, newest first. Redacted
 * Lines are left out. `m.mention = 1` is written out, so SQLite reads the partial
 * index message_mention_ts.
 */
export function mentionLines(db: Database, since: number, limit: number): MentionLine[] {
  return db
    .query(
      `SELECT m.id, m.ts AS time, n.config_id AS serverId, b.display AS buffer, m.kind, m.nick,
              ${plainOf("m")} AS text, m.msgid
       FROM message m
       JOIN buffer b ON b.id = m.buffer_id
       JOIN network n ON n.id = b.network_id
       WHERE m.mention = 1 AND m.ts >= ? AND m.redacted_at IS NULL
         AND (m.${IS_CHAT} OR m.kind = 'kick') AND b.kind = 'channel'
       ORDER BY m.ts DESC, m.id DESC
       LIMIT ?`,
    )
    .all(since, limit) as MentionLine[];
}

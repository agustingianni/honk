/**
 * Lines you missed while the connection was down.
 *
 * When a registered connection is lost, honk notes when it last heard from the server,
 * your nick, and the buffers you had open. After the reconnect, the server's chat
 * history (CHATHISTORY) fills those buffers again. A history line newer than that time
 * was never shown live, so it counts as unread, and as a mention if it is for you (see
 * IrcManager.isForYou): it names you or one of your highlight words, or it is in
 * a DM.
 *
 * The nick matters because after a reconnect the server often gives you "goose_": the
 * dead connection still holds "goose". A line sent while you were away says "goose:".
 */

import { parseTimestampParam } from "./ircLine.ts";
import type { ChatMessage } from "../types.ts";
import { type Casemapping, isChannelName, sameNick } from "./names.ts";
import { isReadableLine } from "./readMarker.ts";

/** What honk knew when the connection was lost. */
export interface MissedWindow {
  /** When honk last heard from the server (local clock, ms). */
  since: number;
  /** Your nick at that time. */
  nick: string;
  /** The buffers open at that time. A channel joined later has no "missed" lines. */
  buffers: ReadonlySet<string>;
}

/**
 * History timestamps come from the server's clock and `since` from ours. Start the
 * window a little early, so a small clock difference doesn't hide a line. A line that
 * honk did show live is dropped as a duplicate before this check.
 */
export const MISSED_MARGIN_MS = 5_000;

/** True if `message`, going into `bufferName`, arrived while the connection was down. */
export function isMissedLine(
  window: MissedWindow | undefined,
  bufferName: string,
  message: ChatMessage,
): boolean {
  return (
    window !== undefined &&
    Boolean(message.isHistory) &&
    isReadableLine(message) &&
    window.buffers.has(bufferName) &&
    message.timestamp.getTime() >= window.since - MISSED_MARGIN_MS
  );
}

/** The batch types a server uses for a CHATHISTORY TARGETS reply. */
export const TARGETS_BATCH_TYPES: ReadonlySet<string> = new Set([
  "draft/chathistory-targets",
  "chathistory-targets",
]);

/** A line of a CHATHISTORY TARGETS reply, as far as honk reads it. */
export interface TargetsLine {
  command: string;
  params: readonly string[];
}

/**
 * The targets a CHATHISTORY TARGETS reply names, channels and DMs, each with the time of
 * its latest message if the line has one:
 *
 *   CHATHISTORY TARGETS #honk timestamp=2026-11-30T10:00:00.000Z -> { name: "#honk", time }
 */
export function targetsOf(
  lines: readonly TargetsLine[],
): { name: string; time?: number }[] {
  const targets: { name: string; time?: number }[] = [];
  for (const line of lines) {
    const [sub, name, stamp] = line.params;
    if (line.command !== "CHATHISTORY" || sub?.toUpperCase() !== "TARGETS" || !name) continue;
    const time = parseTimestampParam(stamp);
    targets.push(time === undefined ? { name } : { name, time });
  }
  return targets;
}

/**
 * The nicks that wrote to you, from the lines of a CHATHISTORY TARGETS reply:
 *
 *   CHATHISTORY TARGETS bob timestamp=2026-11-26T22:02:00.000Z
 *
 * Channels are left out: honk loads their history when it rejoins them. So is your own
 * nick (`ownNicks`), which some servers list for notes to yourself. Nicks are compared
 * with the server's casemapping.
 */
export function dmTargets(
  lines: readonly TargetsLine[],
  ownNicks: readonly string[],
  mapping: Casemapping,
  chantypes: string,
): string[] {
  const nicks: string[] = [];
  for (const { name: target } of targetsOf(lines)) {
    if (isChannelName(target, chantypes)) continue;
    if (ownNicks.some((n) => sameNick(n, target, mapping))) continue;
    if (!nicks.some((n) => sameNick(n, target, mapping))) nicks.push(target);
  }
  return nicks;
}

/** Targets asked for in each TARGETS for the DMs you missed. The server's page cap may lower it. */
export const MISSED_TARGETS = 50;
/** The most TARGETS pages honk asks for the DMs you missed, so a broken server can't loop. */
export const MISSED_TARGETS_PAGES = 20;

/** The TARGETS request in flight for the DMs you missed, and the lines of the pages before it. */
export interface MissedTargetsPaging {
  from: number;
  to: number;
  limit: number;
  /** How many requests were sent, the one in flight too. */
  pages: number;
  /** The lines of every page that came. */
  lines: TargetsLine[];
}

/**
 * The time the next TARGETS page starts at, or undefined when `page` was the last. The
 * reply is in time order, oldest first, so a full page may have left newer targets out.
 * The next page starts at the latest time this one named, so a target with that same
 * time is not lost. A page that is not full, or that names no later time than its
 * start, is the last, and so is page MISSED_TARGETS_PAGES:
 *
 *   50 asked, 50 came, the latest at 10:00:05 -> 10:00:05
 *   50 asked, 12 came                         -> undefined
 */
export function nextTargetsFrom(
  page: readonly { time?: number }[],
  asked: Pick<MissedTargetsPaging, "from" | "limit" | "pages">,
): number | undefined {
  if (page.length < asked.limit || asked.pages >= MISSED_TARGETS_PAGES) return undefined;
  const latest = Math.max(...page.map((t) => t.time ?? -Infinity));
  return latest > asked.from ? latest : undefined;
}

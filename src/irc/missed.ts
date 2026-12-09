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
 *
 * Each server has one MissedLines: the window, and the missed mentions it reports as one
 * batch through its host. The rest of this file is the TARGETS paging that MissedDms uses
 * to find the DMs you missed.
 */

import { parseTimestampParam } from "./ircLine.ts";
import { type Clock, systemClock } from "../clock.ts";
import type { MentionEvent } from "../notify.ts";
import type { ChatMessage } from "../types.ts";
import { isChannelName } from "./names.ts";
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
  return Boolean(message.isHistory) && isReadableLine(message) && isInWindow(window, bufferName, message.timestamp);
}

/** True if a History line at `time`, going into `bufferName`, falls in `window`. */
function isInWindow(window: MissedWindow | undefined, bufferName: string, time: number): boolean {
  return window !== undefined && window.buffers.has(bufferName) && time >= window.since - MISSED_MARGIN_MS;
}

/**
 * History for all channels arrives in separate batches after the rejoin. Wait this long
 * after the last missed mention before reporting them, so they go out as one summary.
 */
const MISSED_REPORT_DELAY_MS = 3_000;

/** What MissedLines needs from the server it belongs to. */
export interface MissedHost {
  /** Tells the listeners about the mentions you missed, as one batch. */
  report(events: MentionEvent[]): void;
}

/**
 * The lines one server's connection missed while it was down: the window, and the
 * missed mentions found in the History after the reconnect. These are reported as one
 * batch, MISSED_REPORT_DELAY_MS after the last one, since the History of each buffer
 * comes in its own reply:
 *
 *   lost(since, "goose", ["#honk", "#rust"])
 *   isMissed("#honk", line)     -> true for a History line from after `since`
 *   mention(event) twice        -> one report(events) with both, 3 s later
 */
export class MissedLines {
  /**
   * Set when a registered connection is lost, or at the start from the Log's Sync
   * marker (see MissedDms, which also widens it with the DMs it opens).
   */
  private window?: MissedWindow;
  /** Missed mentions found in History, waiting to be reported as one batch. */
  private mentions: MentionEvent[] = [];
  private timer: unknown = null;

  constructor(
    private readonly host: MissedHost,
    private readonly clock: Clock = systemClock,
  ) {}

  /**
   * A registered connection was lost: honk last heard from the server at `since`. At the
   * start, MissedDms opens the window from the Log's Sync marker the same way, with no
   * Buffers.
   */
  lost(since: number, nick: string, buffers: Iterable<string>): void {
    this.window = { since, nick, buffers: new Set(buffers) };
  }

  /** When the window began (the drop, or the Sync marker), and your nick then. Undefined with no window. */
  began(): { since: number; nick: string } | undefined {
    return this.window && { since: this.window.since, nick: this.window.nick };
  }

  /** Widens the window to these Buffers too: their History lines from after `since` are missed. */
  add(buffers: Iterable<string>): void {
    if (this.window) this.window = { ...this.window, buffers: new Set([...this.window.buffers, ...buffers]) };
  }

  /** True if `message`, going into `bufferName`, arrived while the connection was down. */
  isMissed(bufferName: string, message: ChatMessage): boolean {
    return isMissedLine(this.window, bufferName, message);
  }

  /** Your nick when the connection was lost: a missed line that names it is for you. */
  nick(): string | undefined {
    return this.window?.nick;
  }

  /**
   * Your nick when the connection was lost, if a History line at `time`, going into
   * `bufferName`, falls in the window. Unlike isMissed it reads only the Buffer and the
   * time: the Log asks it of each History line it stores (#734).
   *
   *   lost at 10:00 as "goose", #honk open
   *   missedNickAt("#honk", 10:05) -> "goose"
   *   missedNickAt("#honk", 09:50) -> undefined (before the drop)
   *   missedNickAt("#later", 10:05) -> undefined (not open at the drop)
   */
  missedNickAt(bufferName: string, time: number): string | undefined {
    return isInWindow(this.window, bufferName, time) ? this.window?.nick : undefined;
  }

  /** A missed line that is a mention: it goes in the next batch. */
  mention(event: MentionEvent): void {
    this.mentions.push(event);
    if (this.timer) this.clock.clearTimeout(this.timer);
    this.timer = this.clock.setTimeout(() => {
      this.timer = null;
      const events = this.mentions;
      this.mentions = [];
      this.host.report(events);
    }, MISSED_REPORT_DELAY_MS);
  }

  /** The server is gone: the batch waiting is never reported. */
  stop(): void {
    if (this.timer) this.clock.clearTimeout(this.timer);
  }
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
 * by their key in the server's casemapping (`fold`).
 */
export function dmTargets(
  lines: readonly TargetsLine[],
  ownNicks: readonly string[],
  fold: (name: string) => string,
  chantypes: string,
): string[] {
  const nicks: string[] = [];
  // Your own nicks count as seen, so they are left out.
  const seen = new Set(ownNicks.map(fold));
  for (const { name: target } of targetsOf(lines)) {
    if (isChannelName(target, chantypes)) continue;
    const key = fold(target);
    if (seen.has(key)) continue;
    seen.add(key);
    nicks.push(target);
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

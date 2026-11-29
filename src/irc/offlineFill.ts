/**
 * Whether the History honk asked for after a reconnect filled a Buffer's Offline time
 * (#249). The offline marker then says "12 lines from History", "nothing missed", or
 * "lines may be missing".
 */

import type { ChatMessage, OfflineFill } from "../types.ts";
import { LOCAL_CLOCK_WINDOW_MS } from "./replay.ts";

/** What one History reply for a Buffer brought. */
export interface LatestReply {
  /** The times of the chat Lines the Buffer did not have yet: not Replays, not Events. */
  newTimes: readonly number[];
  /** The time of the oldest Line in the reply, if it had any. */
  oldest?: number;
  /** It held as many lines as honk asked for, so older ones may be left out. */
  full: boolean;
  /** honk cut it short, such as at a disconnect. */
  incomplete: boolean;
}

export const MISSING: OfflineFill = { kind: "missing" };

/**
 * The result for a Buffer whose last Line before the drop was `last`. History carries
 * the server's clock. When `last` carries honk's clock instead (no server-time), times
 * within LOCAL_CLOCK_WINDOW_MS of it count as the same time, as in replay.ts rule 2.
 */
export function offlineFill(last: Pick<ChatMessage, "timestamp" | "timeFromServer">, reply: LatestReply | "failed"): OfflineFill {
  const lastTime = last.timestamp.getTime();
  const window = last.timeFromServer ? 0 : LOCAL_CLOCK_WINDOW_MS;
  // Lines after the cut may be lost.
  if (reply === "failed" || reply.incomplete) return MISSING;
  // A full page may have left out Lines older than its oldest one.
  const reachesBack = !reply.full || (reply.oldest !== undefined && reply.oldest <= lastTime + window);
  if (!reachesBack) return MISSING;
  return { kind: "filled", lines: reply.newTimes.filter((t) => t > lastTime - window).length };
}

/**
 * The index of the Line an offline marker follows: the last of `messages` whose id is
 * in `after` (OfflineTime.after). -1 when the Buffer had no Line at the drop, such as a
 * channel joined after it, or when that Line was trimmed. It searches from the end,
 * where that Line usually is.
 */
export function lastLineIndex(messages: readonly ChatMessage[], after: readonly string[]): number {
  const ids = new Set(after);
  return messages.findLastIndex((msg) => ids.has(msg.id));
}

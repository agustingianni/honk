/**
 * A Server's Offline times (#248), and whether the History honk asked for after a
 * reconnect filled them (#249). The offline marker then says "12 lines from History",
 * "nothing missed", or "lines may be missing". Each change makes a new array, so the
 * snapshot shows it (see ADR 0005).
 */

import type { ChatMessage, OfflineFill, OfflineTime, ServerState } from "../types.ts";
import { LOCAL_CLOCK_WINDOW_MS } from "./replay.ts";

/** What one History reply for a Buffer brought. */
export interface LatestReply {
  /** The times of the chat Lines the Buffer did not have yet: not Replays, not Events. */
  newTimes: readonly number[];
  /** The time of the oldest Line in the reply, or Infinity when it had none. */
  oldest: number;
  /** It held as many lines as honk asked for, so older ones may be left out. */
  full: boolean;
  /** honk cut it short, such as at a disconnect. */
  incomplete: boolean;
}

const MISSING: OfflineFill = { kind: "missing" };
/** Offline times a Server keeps. A connection that drops all day keeps only the newest. */
const MAX_OFFLINE_TIMES = 50;

/**
 * The result for a Buffer whose last Line before the drop was `last`. History carries
 * the server's clock. When `last` carries honk's clock instead (no server-time), times
 * within LOCAL_CLOCK_WINDOW_MS of it count as the same time, as in replay.ts rule 2.
 */
export function offlineFill(last: Pick<ChatMessage, "timestamp" | "timeFromServer">, reply: LatestReply | "failed"): OfflineFill {
  const lastTime = last.timestamp;
  const window = last.timeFromServer ? 0 : LOCAL_CLOCK_WINDOW_MS;
  // Lines after the cut may be lost.
  if (reply === "failed" || reply.incomplete) return MISSING;
  // A full page may have left out Lines older than its oldest one.
  const reachesBack = !reply.full || reply.oldest <= lastTime + window;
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

/**
 * A registered connection was lost: an Offline time starts after the last Line of each
 * channel and DM. History that has not come for the time before will not come now.
 * `from` is the last time honk heard the server. honk notices a dead link only later:
 * after the computer wakes from sleep, or after its PING gets no answer.
 */
export function startOffline(server: ServerState, from: Date): void {
  const after = server.bufferOrder.flatMap((name) => {
    const buf = server.buffers[name];
    const lastLine = buf?.kind === "status" ? undefined : buf?.messages.at(-1);
    return lastLine ? [lastLine.id] : [];
  });
  const earlier = server.offline?.at(-1);
  if (earlier) replaceLast(server, { filled: withMissing(earlier) });
  server.offline = [...(server.offline ?? []), { from, after }].slice(-MAX_OFFLINE_TIMES);
}

/**
 * Registered again: the open Offline time ends now. When nothing will fill it (no
 * chathistory and no Bouncer playback), each Buffer may be missing Lines.
 */
export function endOffline(server: ServerState, canFill: boolean): void {
  const open = server.offline?.at(-1);
  if (!open || open.to) return;
  replaceLast(server, { to: new Date(), ...(canFill ? {} : { filled: withMissing(open) }) });
}

/**
 * Records whether the History after the last reconnect filled the Offline time of the
 * Buffer with `messages`: once, from the first answer. Returns true when it did.
 */
export function answerOffline(server: ServerState, messages: readonly ChatMessage[], reply: LatestReply | "failed"): boolean {
  const time = server.offline?.at(-1);
  if (!time?.to) return false;
  const last = messages[lastLineIndex(messages, time.after)];
  if (!last || time.filled?.[last.id]) return false;
  replaceLast(server, { filled: { ...time.filled, [last.id]: offlineFill(last, reply) } });
  return true;
}

/** The results of `time`, with each Buffer that has none yet missing Lines. */
function withMissing(time: OfflineTime): Record<string, OfflineFill> {
  return Object.fromEntries(time.after.map((id) => [id, time.filled?.[id] ?? MISSING]));
}

function replaceLast(server: ServerState, patch: Partial<OfflineTime>): void {
  const offline = server.offline ?? [];
  const last = offline.at(-1);
  if (last) server.offline = [...offline.slice(0, -1), { ...last, ...patch }];
}

/**
 * Whether the History honk asked for after a reconnect filled a Buffer's Offline time
 * (#249). The offline marker then says "12 lines from History", "nothing missed", or
 * "lines may be missing".
 */

import type { GapFill } from "../types.ts";

/** What one History reply for a Buffer brought. */
export interface LatestReply {
  /** The times of the Lines the Buffer did not have yet: not Replays. */
  newTimes: readonly number[];
  /** The time of the oldest Line in the reply, if it had any. */
  oldest?: number;
  /** It held as many Lines as honk asked for, so older ones may be left out. */
  full: boolean;
  /** honk cut it short, such as at a disconnect. */
  incomplete: boolean;
}


/** The result for a Buffer whose last Line before the drop was sent at `lastTime`. */
export function gapFill(lastTime: number, reply: LatestReply): GapFill {
  // Lines after the cut may be lost.
  if (reply.incomplete) return { kind: "missing" };
  // A full page may have left out Lines older than its oldest one.
  const reachesBack = !reply.full || (reply.oldest !== undefined && reply.oldest <= lastTime);
  if (!reachesBack) return { kind: "missing" };
  return { kind: "filled", lines: reply.newTimes.filter((t) => t > lastTime).length };
}

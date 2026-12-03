import type { ChatMessage } from "./types.ts";

/**
 * The time now and timers, in one object, so a tracker can run on a fake clock in a
 * test (see fakeClock.ts) instead of on real time:
 *
 *   const clock = fakeClock();
 *   const tracker = new DeliveryTracker(callbacks, clock);
 *   clock.advance(DELIVERY_TIMEOUT_MS);   // the timeout fires, with no real wait
 */
export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/**
 * The farthest ahead of honk's clock a server time may be and still be trusted. A
 * broken server clock that sends 2099 would otherwise hold the Log's Sync marker there,
 * so honk would never again ask for the History it misses, or set your read marker
 * there, so every later line would count as read.
 */
export const MAX_AHEAD_MS = 60 * 60 * 1000;

/** True if the server time `time` is too far ahead of honk's clock `now` to trust. */
export function tooFarAhead(time: number, now: number): boolean {
  return time > now + MAX_AHEAD_MS;
}

/**
 * When a line was sent, decided once where it enters honk (Stream.receive): its
 * server-time tag, or the time it came. A tag too far ahead (a broken server clock)
 * gives the time it came, and the tag's time is kept as `serverTime`.
 */
export interface LineTime {
  readonly time: number;
  readonly timeFromServer: boolean;
  readonly serverTime?: number;
}

/** Only the time of a Line, a Batch or a HistoryMessage, without the rest of it. */
export function timeOf(t: LineTime): LineTime {
  return {
    time: t.time,
    timeFromServer: t.timeFromServer,
    ...(t.serverTime !== undefined && { serverTime: t.serverTime }),
  };
}

/**
 * A LineTime as a ChatMessage holds it, where `time` is called `timestamp`:
 *
 *   messageTime({ time: 10:00, timeFromServer: false, serverTime: 2099-01-01 })
 *   -> { timestamp: 10:00, timeFromServer: false, serverTime: 2099-01-01 }
 */
export function messageTime(t: LineTime): Pick<ChatMessage, "timestamp" | "timeFromServer" | "serverTime"> {
  return {
    timestamp: t.time,
    timeFromServer: t.timeFromServer,
    ...(t.serverTime !== undefined && { serverTime: t.serverTime }),
  };
}

/**
 * A line's time from its server-time tag (`tagged`, in ms, undefined without one) and
 * honk's clock `now`. A tag too far ahead (a broken server clock) gives `now`, and the
 * tag's time is kept as `serverTime` for the Replay rule (ADR 0003, rule 6):
 *
 *   now 10:00, tag 2099-01-01  ->  { time: 10:00, timeFromServer: false, serverTime: 2099-01-01 }
 */
export function timeFromTag(
  tagged: number | undefined,
  now: number,
): LineTime {
  if (tagged === undefined) return { time: now, timeFromServer: false };
  if (tooFarAhead(tagged, now)) return { time: now, timeFromServer: false, serverTime: tagged };
  return { time: tagged, timeFromServer: true };
}

/** Real time: Date.now and the global timers. */
export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

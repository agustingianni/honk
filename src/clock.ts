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

/** Real time: Date.now and the global timers. */
export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

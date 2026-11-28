/**
 * Timers that an AbortSignal cancels, on honk's Clock. Ending an attempt (one
 * AbortController) cancels all of its timers at once:
 *
 *   const ac = new AbortController();
 *   after(clock, 5_000, tick, ac.signal);
 *   ac.abort();                            // tick never runs
 */

import type { Clock } from "../../clock.ts";

/** Runs `fn` after `ms`, unless `signal` aborts first. */
export function after(clock: Clock, ms: number, fn: () => void, signal: AbortSignal): void {
  if (signal.aborted) return;
  const cancel = () => clock.clearTimeout(handle);
  const handle = clock.setTimeout(() => {
    signal.removeEventListener("abort", cancel);
    if (!signal.aborted) fn();
  }, ms);
  signal.addEventListener("abort", cancel, { once: true });
}

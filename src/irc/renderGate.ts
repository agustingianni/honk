// When the Manager's state changes reach React (#198).

import { type Clock, systemClock } from "../clock.ts";

/** During a burst of lines, the shortest time between two renders. */
export const BURST_RENDER_MS = 100;

/**
 * Coalesces all state changes made in one tick (a socket read, a history batch) into
 * one render, run in a microtask. While a connection reads a burst of lines, it pauses
 * every few ms to let keys and frames run (see ReadBurst), and a render at each pause
 * would double the time the burst takes; then renders for the lines come at most
 * every BURST_RENDER_MS, and the last one comes as soon as the burst ends. A render
 * for anything else, such as a key you press, never waits, and shows the lines too.
 *
 *   const gate = new RenderGate(() => render());
 *   gate.request(); gate.request();             // one render, in a microtask
 *   gate.burst(true); gate.request(true);       // for lines, 10 ms after the last render: waits
 *   gate.request();                             // for a key: renders now
 *   gate.burst(false);                          // a held render runs now
 */
export class RenderGate {
  private queued = false;
  /** How many connections are reading a burst of lines. */
  private bursts = 0;
  private last = -Infinity;
  private held: unknown;

  constructor(
    private readonly render: () => void,
    private readonly clock: Clock = systemClock,
  ) {}

  /** Asks for a render. `forLines`: for lines the read loop read, so it may wait during a burst. */
  request(forLines = false): void {
    if (this.queued) {
      if (!forLines) this.runSoon();
      return;
    }
    this.queued = true;
    const wait = forLines && this.bursts > 0 ? this.last + BURST_RENDER_MS - this.clock.now() : 0;
    if (wait > 0) this.held = this.clock.setTimeout(() => this.run(), wait);
    else queueMicrotask(() => this.run());
  }

  /** A connection starts or ends reading a burst of lines. At the end of the last one, a held render runs at once. */
  burst(reading: boolean): void {
    this.bursts += reading ? 1 : -1;
    if (this.bursts === 0) this.runSoon();
  }

  /** A held render runs in a microtask. */
  private runSoon(): void {
    if (this.held === undefined) return;
    this.clock.clearTimeout(this.held);
    this.held = undefined;
    queueMicrotask(() => this.run());
  }

  private run(): void {
    if (!this.queued) return;
    if (this.held !== undefined) this.clock.clearTimeout(this.held);
    this.held = undefined;
    this.queued = false;
    this.render();
    // The gap counts from the end of the render, so slow renders still leave the burst its time.
    this.last = this.clock.now();
  }
}

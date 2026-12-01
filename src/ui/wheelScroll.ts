/**
 * Runs a function before the next frame is drawn. The renderer's requestAnimationFrame
 * in the app, and a queue a test runs by hand.
 */
export interface Frames {
  /** Returns a handle for `cancel`, or null when no frame will come. */
  request(fn: () => void): unknown;
  cancel(handle: unknown): void;
}

/**
 * Moves a scroll view a few rows per frame instead of all at once, so a turn of the
 * wheel slides instead of jumping. A terminal moves text by whole rows only, so this
 * is as smooth as a terminal can scroll.
 *
 * Each step moves a third of the rows still to go, at least one. A small turn moves
 * one row per frame, and a long trackpad swipe starts fast and slows down at the end:
 *
 *   scroll(3)    ->  1, 1, 1
 *   scroll(30)   ->  10, 7, 5, 3, 2, 1, 1, 1
 *
 * The steps come from the renderer's frames, not from a timer: a timer drifts against
 * the frames, so now and then two steps land in one frame and it jumps two rows.
 *
 * A turn the other way drops the rows still to go. The first step moves at once, so
 * the view answers the wheel with no delay.
 */
export class WheelScroll {
  private pending = 0;
  private frame: unknown = null;

  /**
   * `scrollBy` moves the view by `rows` (negative is up) and returns false when it
   * could not move, at the top or at the bottom, which ends the scroll.
   */
  constructor(
    private readonly scrollBy: (rows: number) => boolean,
    private readonly frames: Frames,
  ) {}

  /** Adds `rows` (negative is up) to the rows still to go. */
  scroll(rows: number): void {
    // A turn the other way starts over, and moves at once too.
    if (this.pending * rows < 0) this.stop();
    this.pending += rows;
    if (this.frame === null) this.step();
  }

  /** Drops the rows still to go, for a jump that puts the view somewhere else. */
  stop(): void {
    this.pending = 0;
    if (this.frame !== null) this.frames.cancel(this.frame);
    this.frame = null;
  }

  private readonly step = (): void => {
    this.frame = null;
    const left = Math.abs(this.pending);
    if (left < 1) {
      this.pending = 0;
      return;
    }
    const rows = Math.sign(this.pending) * Math.max(1, Math.ceil(left / 3));
    this.pending -= rows;
    if (!this.scrollBy(rows)) {
      this.pending = 0;
      return;
    }
    if (this.pending === 0) return;
    this.frame = this.frames.request(this.step);
    // No frame will come, so the next turn of the wheel steps at once.
    if (this.frame === null) this.pending = 0;
  };
}

/** Frames a test runs by hand: `run()` runs the functions waiting for the next frame. */
export function manualFrames(): Frames & { run(): void; waiting(): number } {
  let next = 1;
  const queue = new Map<number, () => void>();
  return {
    request: (fn) => {
      const id = next++;
      queue.set(id, fn);
      return id;
    },
    cancel: (handle) => {
      queue.delete(handle as number);
    },
    run: () => {
      const due = [...queue.values()];
      queue.clear();
      for (const fn of due) fn();
    },
    waiting: () => queue.size,
  };
}

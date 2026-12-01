/**
 * Runs a function before the next frame is drawn: the renderer's requestAnimationFrame
 * in the app (see useWheelScroll), and manualFrames, a queue a test runs by hand.
 */
export interface Frames {
  /** Returns a handle for `cancel`, or null when no frame will come. */
  request(fn: () => void): unknown;
  cancel(handle: unknown): void;
}

/** What WheelScroll moves: an OpenTUI scrollbox, or a stand-in in a test. */
export interface ScrollTarget {
  readonly scrollTop: number;
  scrollBy(rows: number): void;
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
 * The first step of a turn moves at once, so the view answers the wheel with no delay.
 * A turn the other way starts over. The slide ends at the top or the bottom, and when
 * something else moved the view since the last step, such as a key, a jump to a search
 * hit, the scrollbar, or a switch to another scrollbox. So no jump needs to stop it.
 */
export class WheelScroll {
  private pending = 0;
  private frame: unknown = null;
  /** Where the last step left the view. */
  private last: { target: ScrollTarget; top: number } | null = null;

  /** `target` gives the view to move now, or null when there is none. */
  constructor(
    private readonly target: () => ScrollTarget | null,
    private readonly frames: Frames,
  ) {}

  /** Adds `rows` (negative is up) to the rows still to go. */
  scroll(rows: number): void {
    if (this.pending * rows < 0) this.stop();
    this.pending += rows;
    if (this.frame === null) this.step(false);
  }

  /** Drops the rows still to go. */
  stop(): void {
    this.pending = 0;
    if (this.frame !== null) this.frames.cancel(this.frame);
    this.frame = null;
  }

  private step(continuing: boolean): void {
    this.frame = null;
    const target = this.target();
    const moved = continuing && (this.last?.target !== target || this.last.top !== target?.scrollTop);
    if (this.pending === 0 || !target || moved) return this.stop();
    const rows = Math.sign(this.pending) * Math.max(1, Math.ceil(Math.abs(this.pending) / 3));
    // OpenTUI applies a scrollBy again after the next layout. Up at the top it moves
    // nothing now, but after a load of older Lines it would pull the view to the top.
    if (rows < 0 && target.scrollTop <= 0) return this.stop();
    this.pending -= rows;
    const before = target.scrollTop;
    target.scrollBy(rows);
    this.last = { target, top: target.scrollTop };
    if (target.scrollTop === before || this.pending === 0) return this.stop();
    this.frame = this.frames.request(() => this.step(true));
    // No frame will come, so the next turn of the wheel steps at once.
    if (this.frame === null) this.pending = 0;
  }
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

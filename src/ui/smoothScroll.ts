/**
 * Runs a function before the next frame is drawn: the renderer's requestAnimationFrame
 * in the app (see useSmoothScroll), and manualFrames, a queue a test runs by hand.
 */
export interface Frames {
  /** Returns a handle for `cancel`, or null when no frame will come. */
  request(fn: () => void): unknown;
  cancel(handle: unknown): void;
}

/** What SmoothScroll moves: an OpenTUI scrollbox, or a stand-in in a test. */
export interface ScrollTarget {
  readonly scrollTop: number;
  scrollBy(rows: number): void;
}

/**
 * Moves a scroll view a few rows per frame instead of all at once, so a turn of the
 * wheel or a PageUp slides instead of jumping. A terminal moves text by whole rows
 * only, so this is as smooth as a terminal can scroll.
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
 * The first step of a scroll moves at once, so the view answers with no delay. A turn
 * the other way starts over. The slide ends at the top or the bottom, and when
 * something else moved the view since the last step, such as sending a line, a jump
 * to a search hit, the scrollbar, a load of older Lines, or a switch to another
 * scrollbox. So no jump needs to stop it.
 */
export class SmoothScroll {
  private pending = 0;
  private frame: unknown = null;
  /** Where the last step left the view. */
  private last: { target: ScrollTarget; top: number } | null = null;

  /** `target` gives the view to move now, or null when there is none. */
  constructor(
    private readonly target: () => ScrollTarget | null,
    private readonly frames: Frames,
  ) {}

  /**
   * Adds `rows` (negative is up) to the rows still to go. A turn the other way, or one
   * after something else moved the view, starts a new slide from where the view is.
   */
  scroll(rows: number): void {
    if (this.pending * rows < 0 || this.movedElsewhere()) this.stop();
    this.pending += rows;
    if (this.frame === null) this.step();
  }

  /** Runs when a slide ends: it went its rows, hit the top or the bottom, or something else moved the view. */
  onEnd: (() => void) | null = null;

  /** Set while a step moves the view, so the scroll it fires sees a slide that runs. */
  private stepping = false;

  /** True while a slide runs, also inside its own steps, the last one too. */
  get sliding(): boolean {
    return this.frame !== null || this.pending !== 0 || this.stepping;
  }

  /** Drops the rows still to go, and returns them (negative is up). */
  stop(): number {
    const rest = this.pending;
    this.pending = 0;
    if (this.frame !== null) this.frames.cancel(this.frame);
    this.frame = null;
    return rest;
  }

  /**
   * True if a slide runs and the view is not where its last step left it. `frame` is
   * set while a slide runs, also inside its own frame, until `step` clears it.
   */
  private movedElsewhere(): boolean {
    if (this.frame === null) return false;
    const target = this.target();
    return this.last?.target !== target || this.last.top !== target?.scrollTop;
  }

  private end(): void {
    this.stop();
    this.onEnd?.();
  }

  private step(): void {
    if (this.movedElsewhere()) return this.end();
    this.frame = null;
    const target = this.target();
    if (this.pending === 0 || !target) {
      this.stop();
      return;
    }
    let rows = Math.sign(this.pending) * Math.max(1, Math.ceil(Math.abs(this.pending) / 3));
    // A step up ends at the top, and at the top there is none. A load of older Lines
    // starts there, and keeps the top Line in place after the next layout. A step in
    // between would undo that: scrollBy is applied again after the layout, and setting
    // scrollTop replaces the jump that waits for it.
    if (rows < 0) rows = Math.max(rows, -target.scrollTop);
    if (rows === 0) return this.end();
    this.pending -= rows;
    const before = target.scrollTop;
    this.stepping = true;
    try {
      target.scrollBy(rows);
    } finally {
      this.stepping = false;
    }
    this.last = { target, top: target.scrollTop };
    if (target.scrollTop === before || this.pending === 0) return this.end();
    this.frame = this.frames.request(() => this.step());
    // No frame will come, so the next scroll steps at once.
    if (this.frame === null) {
      this.pending = 0;
      this.onEnd?.();
    }
  }
}

/** The most frames a test waits for one slide to end. */
const MAX_SLIDE_FRAMES = 20;

/**
 * Frames a test runs by hand. `run()` runs the functions waiting for the next frame.
 * `runAll(frame)` runs frames until the slide ends, each through `frame(run)`, so a
 * test can wrap it in act and read the screen after it:
 *
 *   await frames.runAll(async (run) => {
 *     await act(async () => run());
 *     tops.push(await top());
 *   });
 */
export function manualFrames(): Frames & {
  run(): void;
  runAll(frame?: (run: () => void) => Promise<void>): Promise<void>;
  waiting(): number;
} {
  let next = 1;
  const queue = new Map<number, () => void>();
  const run = () => {
    const due = [...queue.values()];
    queue.clear();
    for (const fn of due) fn();
  };
  return {
    request: (fn) => {
      const id = next++;
      queue.set(id, fn);
      return id;
    },
    cancel: (handle) => {
      queue.delete(handle as number);
    },
    run,
    runAll: async (frame = async (run) => run()) => {
      for (let i = 0; i < MAX_SLIDE_FRAMES && queue.size > 0; i++) await frame(run);
      if (queue.size > 0) throw new Error(`the slide did not end in ${MAX_SLIDE_FRAMES} frames`);
    },
    waiting: () => queue.size,
  };
}

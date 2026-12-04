import { describe, expect, test } from "bun:test";
import { manualFrames, type ScrollTarget, SmoothScroll } from "./smoothScroll.ts";

/**
 * A view `height` rows tall, scrolled to `top`. Like a scrollbox, scrollBy stops at the
 * top and the bottom. It records each scrollBy SmoothScroll makes, and `jump` moves it
 * the way something else would, such as a search hit.
 */
class View implements ScrollTarget {
  readonly steps: number[] = [];
  private top: number;

  constructor(
    private readonly height = 1000,
    top = 500,
  ) {
    this.top = top;
  }

  get scrollTop() {
    return this.top;
  }

  scrollBy(rows: number) {
    this.steps.push(rows);
    this.top = Math.min(this.height, Math.max(0, this.top + rows));
  }

  jump(top: number) {
    this.top = top;
  }
}

/** A SmoothScroll on frames run by hand, moving `target`. */
function setup(target = new View()) {
  const queue = manualFrames();
  let current: ScrollTarget | null = target;
  const scroller = new SmoothScroll(() => current, queue);
  const frames = (n: number) => {
    for (let i = 0; i < n; i++) queue.run();
  };
  return { queue, scroller, frames, target, swap: (next: ScrollTarget | null) => (current = next) };
}

describe("SmoothScroll", () => {
  test("moves one row at once and the rest one per frame", () => {
    const s = setup();
    s.scroller.scroll(3);
    expect(s.target.steps).toEqual([1]);
    s.frames(1);
    expect(s.target.steps).toEqual([1, 1]);
    s.frames(5);
    expect(s.target.steps).toEqual([1, 1, 1]);
    expect(s.queue.waiting()).toBe(0);
  });

  test("stop returns the rows the slide still had to go", () => {
    const s = setup();
    s.scroller.scroll(-30);
    expect(s.target.steps).toEqual([-10]);
    expect(s.scroller.stop()).toBe(-20);
    expect(s.scroller.stop()).toBe(0);
    s.frames(5);
    expect(s.target.steps).toEqual([-10]);
  });

  test("a long scroll starts fast and slows down", () => {
    const s = setup();
    s.scroller.scroll(-30);
    s.frames(20);
    expect(s.target.steps).toEqual([-10, -7, -5, -3, -2, -1, -1, -1]);
    expect(s.target.scrollTop).toBe(470);
  });

  test("scrolls that come during a slide add up", () => {
    const s = setup();
    s.scroller.scroll(3);
    s.scroller.scroll(3);
    s.frames(20);
    expect(s.target.scrollTop).toBe(506);
  });

  test("a scroll the other way starts over, and moves at once", () => {
    const s = setup();
    s.scroller.scroll(30);
    s.scroller.scroll(-3);
    expect(s.target.steps).toEqual([10, -1]);
    s.frames(20);
    expect(s.target.steps).toEqual([10, -1, -1, -1]);
  });

  test("stops at the top and at the bottom", () => {
    const top = setup(new View(1000, 4));
    top.scroller.scroll(-30);
    top.frames(20);
    // -10 would pass the top, so the step moves -4, and then there is none: OpenTUI
    // applies a scrollBy again after the next layout, after a load of older Lines.
    expect(top.target.steps).toEqual([-4]);
    expect(top.queue.waiting()).toBe(0);
    const bottom = setup(new View(1000, 998));
    bottom.scroller.scroll(30);
    bottom.frames(20);
    // At the bottom, the step that cannot move ends the slide.
    expect(bottom.target.steps).toEqual([10, 7]);
    expect(bottom.target.scrollTop).toBe(1000);
    expect(bottom.queue.waiting()).toBe(0);
  });

  test("stops when something else moved the view, such as a jump to a search hit", () => {
    const s = setup();
    s.scroller.scroll(30);
    s.target.jump(200);
    s.frames(20);
    expect(s.target.steps).toEqual([10]);
    expect(s.target.scrollTop).toBe(200);
  });

  test("a scroll after something else moved the view starts there, at once", () => {
    const s = setup();
    s.scroller.scroll(30);
    s.target.jump(200);
    s.scroller.scroll(3);
    // The 20 rows left of the old slide are gone, and the new one moves at once.
    expect(s.target.scrollTop).toBe(201);
    s.frames(20);
    expect(s.target.scrollTop).toBe(203);
  });

  test("never moves another view, such as the next Buffer's", () => {
    const s = setup();
    s.scroller.scroll(30);
    const next = new View();
    s.swap(next);
    s.frames(20);
    expect(next.steps).toEqual([]);
    expect(s.queue.waiting()).toBe(0);
  });

  test("with no frame to come, the next scroll steps at once", () => {
    const target = new View();
    const scroller = new SmoothScroll(() => target, { request: () => null, cancel: () => {} });
    scroller.scroll(3);
    scroller.scroll(3);
    expect(target.steps).toEqual([1, 1]);
  });

  test("onEnd runs when a slide ends: after its rows, at the top, and when something else moved the view", () => {
    const s = setup();
    let ends = 0;
    s.scroller.onEnd = () => ends++;
    s.scroller.scroll(3);
    s.frames(5);
    expect(ends).toBe(1);

    const top = setup(new View(1000, 2));
    top.scroller.onEnd = () => ends++;
    top.scroller.scroll(-9);
    top.frames(5);
    expect(ends).toBe(2);

    s.scroller.scroll(9);
    s.target.jump(100);
    s.frames(1);
    expect(ends).toBe(3);
  });

  test("sliding is true during every step, the last one too, and false after", () => {
    const seen: boolean[] = [];
    let scroller: SmoothScroll | undefined;
    const view = new View();
    const scrollBy = view.scrollBy.bind(view);
    view.scrollBy = (rows: number) => {
      scrollBy(rows);
      seen.push(scroller!.sliding);
    };
    const s = setup(view);
    scroller = s.scroller;
    s.scroller.scroll(3);
    s.frames(5);
    expect(seen).toEqual([true, true, true]);
    expect(s.scroller.sliding).toBe(false);
  });
});

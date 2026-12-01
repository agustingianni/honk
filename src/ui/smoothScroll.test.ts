import { describe, expect, test } from "bun:test";
import { manualFrames, type ScrollTarget, SmoothScroll } from "./smoothScroll.ts";

/** A view `height` rows tall, scrolled to `top`, that records each step. */
function view(height = 1000, top = 500) {
  const steps: number[] = [];
  const target: { steps: number[]; scrollTop: number; scrollBy(rows: number): void } = {
    steps,
    scrollTop: top,
    scrollBy(rows) {
      const next = Math.min(height, Math.max(0, this.scrollTop + rows));
      if (next !== this.scrollTop) steps.push(next - this.scrollTop);
      this.scrollTop = next;
    },
  };
  return target;
}

/** A SmoothScroll on frames run by hand, moving `target`. */
function setup(target = view()) {
  const queue = manualFrames();
  let current: ScrollTarget | null = target;
  const wheel = new SmoothScroll(() => current, queue);
  const frames = (n: number) => {
    for (let i = 0; i < n; i++) queue.run();
  };
  return { queue, wheel, frames, target, swap: (next: ScrollTarget | null) => (current = next) };
}

describe("SmoothScroll", () => {
  test("moves one row at once and the rest one per frame", () => {
    const s = setup();
    s.wheel.scroll(3);
    expect(s.target.steps).toEqual([1]);
    s.frames(1);
    expect(s.target.steps).toEqual([1, 1]);
    s.frames(5);
    expect(s.target.steps).toEqual([1, 1, 1]);
    expect(s.queue.waiting()).toBe(0);
  });

  test("a long scroll starts fast and slows down", () => {
    const s = setup();
    s.wheel.scroll(-30);
    s.frames(20);
    expect(s.target.steps).toEqual([-10, -7, -5, -3, -2, -1, -1, -1]);
    expect(s.target.scrollTop).toBe(470);
  });

  test("turns that come during a scroll add up", () => {
    const s = setup();
    s.wheel.scroll(3);
    s.wheel.scroll(3);
    s.frames(20);
    expect(s.target.scrollTop).toBe(506);
  });

  test("a turn the other way starts over, and moves at once", () => {
    const s = setup();
    s.wheel.scroll(30);
    s.wheel.scroll(-3);
    expect(s.target.steps).toEqual([10, -1]);
    s.frames(20);
    expect(s.target.steps).toEqual([10, -1, -1, -1]);
  });

  test("stops at the top and at the bottom", () => {
    const s = setup(view(1000, 2));
    s.wheel.scroll(-30);
    s.frames(20);
    expect(s.target.scrollTop).toBe(0);
    expect(s.queue.waiting()).toBe(0);
  });

  test("never steps up at the top, where OpenTUI would apply the step again later", () => {
    const target = view(1000, 0);
    const calls: number[] = [];
    const by = target.scrollBy.bind(target);
    target.scrollBy = (rows) => {
      calls.push(rows);
      by(rows);
    };
    const s = setup(target);
    s.wheel.scroll(-3);
    s.frames(5);
    expect(calls).toEqual([]);
  });

  test("stops when something else moved the view, such as a key or a jump", () => {
    const s = setup();
    s.wheel.scroll(30);
    s.target.scrollTop = 200;
    s.frames(20);
    expect(s.target.steps).toEqual([10]);
    expect(s.target.scrollTop).toBe(200);
    // The next turn starts from where the view is now.
    s.wheel.scroll(3);
    expect(s.target.scrollTop).toBe(201);
  });

  test("a step up never goes past the top, where OpenTUI would apply the rest later", () => {
    const target = view(1000, 4);
    const calls: number[] = [];
    const by = target.scrollBy.bind(target);
    target.scrollBy = (rows) => {
      calls.push(rows);
      by(rows);
    };
    const s = setup(target);
    s.wheel.scroll(-30);
    s.frames(5);
    // -10 would pass the top: it moves -4, to the top, and the slide ends there.
    expect(calls).toEqual([-4]);
    expect(s.queue.waiting()).toBe(0);
  });

  test("a turn after something else moved the view starts there, at once", () => {
    const s = setup();
    s.wheel.scroll(30);
    s.target.scrollTop = 200;
    s.wheel.scroll(3);
    // The 20 rows left of the old slide are gone, and the new one moves at once.
    expect(s.target.scrollTop).toBe(201);
    s.frames(20);
    expect(s.target.scrollTop).toBe(203);
  });

  test("never moves another view, such as the next Buffer's", () => {
    const s = setup();
    s.wheel.scroll(30);
    const next = view();
    s.swap(next);
    s.frames(20);
    expect(next.steps).toEqual([]);
    expect(s.queue.waiting()).toBe(0);
  });

  test("with no frame to come, the next turn steps at once", () => {
    const target = view();
    const wheel = new SmoothScroll(() => target, { request: () => null, cancel: () => {} });
    wheel.scroll(3);
    wheel.scroll(3);
    expect(target.steps).toEqual([1, 1]);
  });
});

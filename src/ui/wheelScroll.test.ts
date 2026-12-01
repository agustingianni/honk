import { describe, expect, test } from "bun:test";
import { manualFrames, WheelScroll } from "./wheelScroll.ts";

/** A WheelScroll on frames run by hand that records each step, in a view `height` rows tall. */
function setup(height = 1000, start = 500) {
  const queue = manualFrames();
  const steps: number[] = [];
  let top = start;
  const wheel = new WheelScroll((rows) => {
    const next = Math.min(height, Math.max(0, top + rows));
    if (next === top) return false;
    steps.push(next - top);
    top = next;
    return true;
  }, queue);
  const frames = (n: number) => {
    for (let i = 0; i < n; i++) queue.run();
  };
  return { queue, steps, wheel, frames, top: () => top };
}

describe("WheelScroll", () => {
  test("moves one row at once and the rest one per frame", () => {
    const s = setup();
    s.wheel.scroll(3);
    expect(s.steps).toEqual([1]);
    s.frames(1);
    expect(s.steps).toEqual([1, 1]);
    s.frames(5);
    expect(s.steps).toEqual([1, 1, 1]);
    expect(s.queue.waiting()).toBe(0);
  });

  test("a long scroll starts fast and slows down", () => {
    const s = setup();
    s.wheel.scroll(-30);
    s.frames(20);
    expect(s.steps).toEqual([-10, -7, -5, -3, -2, -1, -1, -1]);
    expect(s.top()).toBe(470);
  });

  test("turns that come during a scroll add up", () => {
    const s = setup();
    s.wheel.scroll(3);
    s.wheel.scroll(3);
    s.frames(20);
    expect(s.top()).toBe(506);
  });

  test("a turn the other way drops the rows still to go", () => {
    const s = setup();
    s.wheel.scroll(30);
    s.wheel.scroll(-3);
    // 10 down at once, and the turn up moves at once too.
    expect(s.steps).toEqual([10, -1]);
    s.frames(20);
    expect(s.steps).toEqual([10, -1, -1, -1]);
    expect(s.top()).toBe(507);
  });

  test("stops at the top and at the bottom", () => {
    const s = setup(1000, 2);
    s.wheel.scroll(-30);
    s.frames(20);
    expect(s.top()).toBe(0);
    expect(s.queue.waiting()).toBe(0);
  });

  test("with no frame to come, the next turn steps at once", () => {
    const steps: number[] = [];
    const wheel = new WheelScroll(
      (rows) => {
        steps.push(rows);
        return true;
      },
      { request: () => null, cancel: () => {} },
    );
    wheel.scroll(3);
    wheel.scroll(3);
    expect(steps).toEqual([1, 1]);
  });

  test("stop drops the rows still to go", () => {
    const s = setup();
    s.wheel.scroll(30);
    s.wheel.stop();
    s.frames(20);
    expect(s.steps).toEqual([10]);
    expect(s.queue.waiting()).toBe(0);
  });
});

import { describe, expect, test } from "bun:test";
import type { ChatMessage } from "../types.ts";
import { type FeedRow, feedRows } from "./eventRuns.ts";
import { feedWindow, growAbove, growBelow, MIN_WINDOW_ROWS, windowRows } from "./feedWindow.ts";

function say(i: number): ChatMessage {
  return { id: `m${i}`, timestamp: i * 1000, timeFromServer: false, kind: "message", from: "fern", text: `line ${i}` };
}

function join(i: number, nick: string): ChatMessage {
  return { ...say(i), kind: "join", from: nick, text: "", event: { move: "join", nick } };
}

/** `count` Lines, one row each. */
function plain(count: number): { lines: ChatMessage[]; feed: FeedRow[] } {
  const lines = Array.from({ length: count }, (_, i) => say(i));
  return { lines, feed: feedRows(lines, () => false, () => false, () => false) };
}

describe("windowRows", () => {
  test("is two screens, and never fewer than MIN_WINDOW_ROWS", () => {
    expect(windowRows(24)).toBe(MIN_WINDOW_ROWS);
    expect(windowRows(80)).toBe(160);
  });
});

describe("feedWindow: the start", () => {
  test("at the bottom, draws the last rows", () => {
    const { lines, feed } = plain(600);
    expect(feedWindow(feed, lines, 100, { start: null, end: null }).start).toBe(500);
  });

  test("a feed shorter than the window is drawn whole", () => {
    const { lines, feed } = plain(40);
    expect(feedWindow(feed, lines, 100, { start: null, end: null }).start).toBe(0);
  });

  test("scrolled up, starts at the anchor even after new Lines arrive", () => {
    const { lines, feed } = plain(600);
    expect(feedWindow(feed, lines, 100, { start: "m300", end: null }).start).toBe(300);
    const more = plain(900);
    expect(feedWindow(more.feed, more.lines, 100, { start: "m300", end: null }).start).toBe(300);
  });

  test("an anchor below the last rows still draws the last rows", () => {
    const { lines, feed } = plain(600);
    expect(feedWindow(feed, lines, 100, { start: "m550", end: null }).start).toBe(500);
  });

  test("an anchor that is gone starts at the first row", () => {
    const { lines, feed } = plain(600);
    expect(feedWindow(feed, lines, 100, { start: "gone", end: null }).start).toBe(0);
  });

  test("an anchor inside a folded run starts at the run", () => {
    const lines = [...Array.from({ length: 200 }, (_, i) => say(i)), join(200, "a"), join(201, "b"), join(202, "c"), say(203)];
    const feed = feedRows(lines, () => false, () => false, () => false);
    const run = feed.findIndex((row) => row.run !== undefined);
    expect(run).toBe(200);
    expect(feedWindow(feed, lines, 2, { start: "m201", end: null }).start).toBe(run);
  });

  test("a Line to keep is drawn, with a window of rows above it", () => {
    const { lines, feed } = plain(600);
    expect(feedWindow(feed, lines, 100, { start: null, end: null }, ["m250"]).start).toBe(150);
    expect(feedWindow(feed, lines, 100, { start: null, end: null }, ["m30"]).start).toBe(0);
    expect(feedWindow(feed, lines, 100, { start: null, end: null }, ["m590"]).start).toBe(490);
    expect(feedWindow(feed, lines, 100, { start: "m400", end: null }, [undefined, "m350", null]).start).toBe(250);
    expect(feedWindow(feed, lines, 100, { start: null, end: null }, ["gone"]).start).toBe(500);
  });
});

describe("feedWindow: the end", () => {
  test("scrolled up, new Lines past the end are not drawn", () => {
    const { lines, feed } = plain(600);
    expect(feedWindow(feed, lines, 100, { start: "m300", end: "m499" })).toEqual({ start: 300, end: 500 });
    const more = plain(900);
    expect(feedWindow(more.feed, more.lines, 100, { start: "m300", end: "m499" })).toEqual({ start: 300, end: 500 });
  });

  test("when the Buffer's limit drops the end Line, the first rows are drawn, not every row", () => {
    // m0..m599 dropped, 500 Lines left: m600..m1099.
    const lines = Array.from({ length: 500 }, (_, i) => say(600 + i));
    const feed = feedRows(lines, () => false, () => false, () => false);
    expect(feedWindow(feed, lines, 100, { start: "m300", end: "m499" })).toEqual({ start: 0, end: 100 });
  });

  test("a Line to keep below the end is drawn, with a window of rows below it", () => {
    const { lines, feed } = plain(900);
    expect(feedWindow(feed, lines, 100, { start: "m300", end: "m499" }, ["m700"])).toEqual({ start: 300, end: 800 });
    expect(feedWindow(feed, lines, 100, { start: "m300", end: "m499" }, ["m850"])).toEqual({ start: 300, end: 900 });
    expect(feedWindow(feed, lines, 100, { start: "m300", end: "m499" }, ["m400", undefined, "gone"])).toEqual({ start: 300, end: 500 });
  });

  test("an end Line that gets no row any more ends the window at the row above it", () => {
    const at = (count: number, hidden: number) => {
      const lines = Array.from({ length: count }, (_, i) => say(i));
      return feedWindow(feedRows(lines, () => false, () => false, (i) => i === hidden), lines, 100, {
        start: "m300",
        end: `m${hidden}`,
      });
    };
    // The last Line: no row comes after it.
    expect(at(500, 499)).toEqual({ start: 300, end: 499 });
    // A Line in the middle: the row of m451 comes right after it.
    expect(at(600, 450)).toEqual({ start: 300, end: 450 });
  });

  test("growing above or below keeps the window at most three windows", () => {
    expect(growAbove({ start: 500, end: 900 }, 100)).toEqual({ start: 400, end: 700 });
    expect(growAbove({ start: 50, end: 150 }, 100)).toEqual({ start: 0, end: 150 });
    expect(growBelow({ start: 300, end: 600 }, 1000, 100)).toEqual({ start: 400, end: 700 });
    expect(growBelow({ start: 850, end: 950 }, 1000, 100)).toEqual({ start: 850, end: 1000 });
    let window = { start: 2000, end: 2100 };
    for (let i = 0; i < 30; i++) {
      window = i % 7 < 4 ? growAbove(window, 100) : growBelow(window, 5000, 100);
      expect(window.end - window.start).toBeLessThanOrEqual(300);
    }
  });
});

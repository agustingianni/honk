import { describe, expect, test } from "bun:test";
import type { ChatMessage } from "../types.ts";
import { type FeedRow, feedRows } from "./eventRuns.ts";
import { FROM_FIRST, MIN_WINDOW_ROWS, windowRows, windowStart } from "./feedWindow.ts";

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

describe("windowStart", () => {
  test("at the bottom, draws the last rows", () => {
    const { lines, feed } = plain(600);
    expect(windowStart(feed, lines, 100, null)).toBe(500);
  });

  test("a feed shorter than the window is drawn whole", () => {
    const { lines, feed } = plain(40);
    expect(windowStart(feed, lines, 100, null)).toBe(0);
  });

  test("scrolled up, starts at the anchor even after new Lines arrive", () => {
    const { lines, feed } = plain(600);
    expect(windowStart(feed, lines, 100, "m300")).toBe(300);
    const more = plain(900);
    expect(windowStart(more.feed, more.lines, 100, "m300")).toBe(300);
  });

  test("an anchor below the last rows still draws the last rows", () => {
    const { lines, feed } = plain(600);
    expect(windowStart(feed, lines, 100, "m550")).toBe(500);
  });

  test("an anchor that is gone draws every row", () => {
    const { lines, feed } = plain(600);
    expect(windowStart(feed, lines, 100, "gone")).toBe(0);
  });

  test("FROM_FIRST draws every row", () => {
    const { lines, feed } = plain(600);
    expect(windowStart(feed, lines, 100, FROM_FIRST)).toBe(0);
  });

  test("an anchor inside a folded run starts at the run", () => {
    const lines = [...Array.from({ length: 200 }, (_, i) => say(i)), join(200, "a"), join(201, "b"), join(202, "c"), say(203)];
    const feed = feedRows(lines, () => false, () => false, () => false);
    const run = feed.findIndex((row) => row.run !== undefined);
    expect(run).toBe(200);
    expect(windowStart(feed, lines, 2, "m201")).toBe(run);
  });

  test("a search hit far up is drawn, with a window of rows above it", () => {
    const { lines, feed } = plain(600);
    expect(windowStart(feed, lines, 100, null, "m250")).toBe(150);
    expect(windowStart(feed, lines, 100, null, "m30")).toBe(0);
    expect(windowStart(feed, lines, 100, null, "m590")).toBe(490);
  });
});

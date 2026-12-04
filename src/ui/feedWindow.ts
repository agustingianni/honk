// Which rows of the feed ChatPane draws (#510). A Buffer holds up to 500 Lines (5000 with
// History), and a React component per Line makes a burst of new Lines cost one new row
// each. ChatPane draws only the rows from a start row to an end row, and every row of the
// feed is at least one terminal row tall, so a count of rows is enough to fill the screen.

import type { ChatMessage } from "../types.ts";
import { type FeedRow, firstRowAfter, rowIndexWith } from "./eventRuns.ts";

/** The fewest feed rows ChatPane draws at the bottom, on any terminal. */
export const MIN_WINDOW_ROWS = 100;

/** How many feed rows ChatPane draws at the bottom, and shows more by, for a terminal `height` rows tall. */
export function windowRows(height: number): number {
  return Math.max(MIN_WINDOW_ROWS, 2 * height);
}

/** The rows of the feed that ChatPane draws: from `start` up to, not including, `end`. */
export interface FeedWindow {
  start: number;
  end: number;
}

/**
 * The rows of `feed` to draw. At the bottom (`at` all null), the last `rows` rows.
 * Scrolled up, the window starts at the row that holds Line `at.start`, so new Lines
 * don't move what you read; when that Line is gone (a full scrollback dropped it), it
 * starts at the first row. It also ends at the row that holds Line `at.end`, so a new
 * Line adds no drawn row below the view (#537); when that Line is gone, every drawn row
 * went, and the window is `rows` rows from its start. A row that holds a Line of
 * `keepIds` (a search hit, or the Line that was first before older Lines loaded) is
 * always drawn, with a window of rows above and below it. A run of Events on the end row
 * still takes in new Events, since they go in the same row.
 *
 *   600 rows, rows 100, at the bottom             -> { start: 500, end: 600 }
 *   900 rows, rows 100, start m300, end m499      -> { start: 300, end: 500 }
 */
export function feedWindow(
  feed: readonly FeedRow[],
  lines: readonly ChatMessage[],
  rows: number,
  at: { start: string | null; end: string | null },
  keepIds: readonly (string | null | undefined)[] = [],
): FeedWindow {
  let start = Math.max(0, feed.length - rows);
  if (at.start !== null) start = Math.min(start, rowIndex(feed, lines, at.start) ?? 0);
  let end = feed.length;
  if (at.end !== null) {
    // Before the first row of a later Line, which also works for an end Line that has no
    // row of its own (hidden, or inside a run).
    const line = lines.findIndex((line) => line.id === at.end);
    const after = line === -1 ? -1 : firstRowAfter(feed, line);
    if (line === -1) end = Math.min(feed.length, start + rows);
    else if (after !== -1) end = after;
  }
  for (const id of keepIds) {
    const keep = id == null ? undefined : rowIndex(feed, lines, id);
    if (keep === undefined) continue;
    start = Math.min(start, Math.max(0, keep - rows));
    end = Math.max(end, Math.min(feed.length, keep + rows));
  }
  return { start, end };
}

/**
 * The window after a scroll near its top drew `rows` more rows above. It keeps two
 * windows below the old start and leaves out the rows below them, so it stays at most
 * three windows. The view is within a screen of the old start, so at least two screens
 * stay below it, and a scroll there does not grow the window below at once.
 *
 *   { start: 500, end: 900 }, rows 100  -> { start: 400, end: 700 }
 */
export function growAbove(window: FeedWindow, rows: number): FeedWindow {
  return { start: Math.max(0, window.start - rows), end: Math.min(window.end, window.start + 2 * rows) };
}

/**
 * The mirror of growAbove, for a scroll near the bottom of the window, in a feed of
 * `length` rows: it keeps two windows above the old end.
 *
 *   { start: 300, end: 600 }, 1000 rows, rows 100  -> { start: 400, end: 700 }
 */
export function growBelow(window: FeedWindow, length: number, rows: number): FeedWindow {
  return { start: Math.max(window.start, window.end - 2 * rows), end: Math.min(length, window.end + rows) };
}

/** The index in `feed` of the row that holds Line `id`. See rowIndexWith. */
function rowIndex(feed: readonly FeedRow[], lines: readonly ChatMessage[], id: string): number | undefined {
  const at = rowIndexWith(feed, lines, id);
  return at === -1 ? undefined : at;
}

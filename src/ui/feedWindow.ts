// Which rows of the feed ChatPane draws (#510). A Buffer holds up to 500 Lines (5000 with
// History), and a React component per Line makes a burst of new Lines cost one new row
// each. ChatPane draws only the rows from a start row to the end, and every row of the
// feed is at least one terminal row tall, so a count of rows is enough to fill the screen.

import type { ChatMessage } from "../types.ts";
import { type FeedRow, rowIndexWith } from "./eventRuns.ts";

/** The fewest feed rows ChatPane draws at the bottom, on any terminal. */
export const MIN_WINDOW_ROWS = 100;

/** How many feed rows ChatPane draws at the bottom, and shows more by, for a terminal `height` rows tall. */
export function windowRows(height: number): number {
  return Math.max(MIN_WINDOW_ROWS, 2 * height);
}

/**
 * The index of the first row of `feed` to draw. At the bottom (`anchorId` null), it is
 * the last `rows` rows. Scrolled up, the window starts at the row that holds Line
 * `anchorId`, so new Lines don't move what you read; when that Line is gone (a full
 * scrollback dropped it), every row is drawn. A row that holds a Line of `keepIds` (a
 * search hit, or the Line that was first before older Lines loaded) is always drawn,
 * with a window of rows above it.
 *
 *   600 rows, rows 100, at the bottom          -> 500
 *   600 rows, rows 100, anchored on row 300    -> 300
 */
export function windowStart(
  feed: readonly FeedRow[],
  lines: readonly ChatMessage[],
  rows: number,
  anchorId: string | null,
  keepIds: readonly (string | null | undefined)[] = [],
): number {
  let start = Math.max(0, feed.length - rows);
  if (anchorId !== null) start = Math.min(start, rowIndex(feed, lines, anchorId) ?? 0);
  for (const id of keepIds) {
    const keep = id == null ? undefined : rowIndex(feed, lines, id);
    if (keep !== undefined) start = Math.min(start, Math.max(0, keep - rows));
  }
  return start;
}

/** The Lines whose rows a window starts and ends at, scrolled up. See feedWindow. */
export interface WindowLines {
  start: string | null;
  end: string | null;
}

/**
 * The rows of `feed` to draw: from `start` up to, not including, `end`. The start is as
 * windowStart finds it. Scrolled up, the window also ends at the row that holds Line
 * `at.end`, so a new Line adds no drawn row below the view (#537). When that Line is gone,
 * it is `rows` rows from the start; with no end Line, it ends at the last row. A row that
 * holds a Line of `keepIds` is drawn, with a window of rows below it too. A run of Events
 * on the end row still takes in new Events, since they go in the same row.
 *
 *   900 rows, rows 100, start m300, end m499  -> { start: 300, end: 500 }
 */
export function feedWindow(
  feed: readonly FeedRow[],
  lines: readonly ChatMessage[],
  rows: number,
  at: WindowLines,
  keepIds: readonly (string | null | undefined)[] = [],
): { start: number; end: number } {
  const start = windowStart(feed, lines, rows, at.start, keepIds);
  if (at.end === null) return { start, end: feed.length };
  // The Buffer's limit drops Lines from the top: with the end Line, every drawn row went.
  // Otherwise the window ends before the first row of a later Line, which also works for
  // an end Line that has no row of its own (hidden, or inside a run).
  const line = lines.findIndex((line) => line.id === at.end);
  const after = line === -1 ? -1 : feed.findIndex((row) => row.index > line);
  let end = line === -1 ? Math.min(feed.length, start + rows) : after === -1 ? feed.length : after;
  for (const id of keepIds) {
    const keep = id == null ? undefined : rowIndex(feed, lines, id);
    if (keep !== undefined) end = Math.max(end, Math.min(feed.length, keep + rows));
  }
  return { start, end };
}

/** The index in `feed` of the row that holds Line `id`. See rowIndexWith. */
function rowIndex(feed: readonly FeedRow[], lines: readonly ChatMessage[], id: string): number | undefined {
  const at = rowIndexWith(feed, lines, id);
  return at === -1 ? undefined : at;
}

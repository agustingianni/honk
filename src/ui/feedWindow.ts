// Which rows of the feed ChatPane draws (#510). A Buffer holds up to 500 Lines (5000 with
// History), and a React component per Line makes a burst of new Lines cost one new row
// each. ChatPane draws only the rows from a start row to the end, and every row of the
// feed is at least one terminal row tall, so a count of rows is enough to fill the screen.

import type { ChatMessage } from "../types.ts";
import { type FeedRow, rowWith } from "./eventRuns.ts";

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

/** The index in `feed` of the row that holds Line `id`. See rowWith. */
function rowIndex(feed: readonly FeedRow[], lines: readonly ChatMessage[], id: string): number | undefined {
  const row = rowWith(feed, lines, id);
  return row === undefined ? undefined : feed.indexOf(row);
}

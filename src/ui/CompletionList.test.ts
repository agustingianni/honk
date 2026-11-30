import { expect, test } from "bun:test";
import { COMPLETION_ROWS, rowsFor } from "./CompletionList.tsx";

test("a short pane shows fewer matches, and keeps a row for the counter", () => {
  // 20 matches in 30 rows: 8 matches, the counter and the border.
  expect(rowsFor(20, 30)).toBe(COMPLETION_ROWS);
  // 3 matches need no counter.
  expect(rowsFor(3, 5)).toBe(3);
  // 20 matches in 6 rows: the border, the counter and 3 matches.
  expect(rowsFor(20, 6)).toBe(3);
  expect(rowsFor(20, 1)).toBe(1);
});

import { expect, test } from "bun:test";
import { COMPLETION_ROWS, windowStart } from "./CompletionList.tsx";

test("a list that fits does not scroll", () => {
  expect(windowStart(COMPLETION_ROWS - 1, COMPLETION_ROWS)).toBe(0);
});

test("a long list keeps the selection in the middle, and stops at both ends", () => {
  expect(windowStart(0, 20)).toBe(0);
  expect(windowStart(10, 20)).toBe(10 - COMPLETION_ROWS / 2);
  expect(windowStart(19, 20)).toBe(20 - COMPLETION_ROWS);
});

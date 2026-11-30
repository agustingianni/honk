import { expect, test } from "bun:test";
import { windowStart } from "./matchList.tsx";

test("a list that fits does not scroll", () => {
  expect(windowStart(7, 8, 8)).toBe(0);
});

test("a long list keeps the selection in the middle, and stops at both ends", () => {
  expect(windowStart(0, 20, 8)).toBe(0);
  expect(windowStart(10, 20, 8)).toBe(6);
  expect(windowStart(19, 20, 8)).toBe(12);
});

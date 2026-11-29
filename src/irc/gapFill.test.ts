import { expect, test } from "bun:test";
import { gapFill } from "./gapFill.ts";

/** The time of the Buffer's last Line from before the drop. */
const LAST = 1_000_000;

test("a reply that is not full covers the gap, and counts its new Lines after the last one", () => {
  const reply = { newTimes: [LAST + 1, LAST + 2], oldest: LAST + 1, full: false, incomplete: false };
  expect(gapFill(LAST, reply)).toEqual({ kind: "filled", lines: 2 });
});

test("a full reply that does not reach back to the last Line leaves Lines missing", () => {
  const reply = { newTimes: [LAST + 5, LAST + 6], oldest: LAST + 5, full: true, incomplete: false };
  expect(gapFill(LAST, reply)).toEqual({ kind: "missing" });
});

test("a full reply that reaches back to the last Line covers the gap; older new Lines do not count", () => {
  const reply = { newTimes: [LAST - 10, LAST + 3], oldest: LAST - 10, full: true, incomplete: false };
  expect(gapFill(LAST, reply)).toEqual({ kind: "filled", lines: 1 });
});

test("a reply that honk cut short leaves Lines missing", () => {
  const reply = { newTimes: [LAST + 1], oldest: LAST - 1, full: false, incomplete: true };
  expect(gapFill(LAST, reply)).toEqual({ kind: "missing" });
});

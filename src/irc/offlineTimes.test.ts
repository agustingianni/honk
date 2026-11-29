import { expect, test } from "bun:test";
import { offlineFill } from "./offlineTimes.ts";

/** The time of the Buffer's last Line from before the drop, and that Line: with the server's clock, or honk's. */
const LAST = 1_000_000;
const SERVER = { timestamp: new Date(LAST), timeFromServer: true };
const LOCAL = { timestamp: new Date(LAST), timeFromServer: false };

test("a reply that is not full fills the offline time, and counts its new Lines after the last one", () => {
  const reply = { newTimes: [LAST + 1, LAST + 2], oldest: LAST + 1, full: false, incomplete: false };
  expect(offlineFill(SERVER, reply)).toEqual({ kind: "filled", lines: 2 });
});

test("a full reply that does not reach back to the last Line leaves Lines missing", () => {
  const reply = { newTimes: [LAST + 5, LAST + 6], oldest: LAST + 5, full: true, incomplete: false };
  expect(offlineFill(SERVER, reply)).toEqual({ kind: "missing" });
});

test("a full reply that reaches back to the last Line fills the offline time; older new Lines do not count", () => {
  const reply = { newTimes: [LAST - 10, LAST + 3], oldest: LAST - 10, full: true, incomplete: false };
  expect(offlineFill(SERVER, reply)).toEqual({ kind: "filled", lines: 1 });
});

test("a reply that honk cut short leaves Lines missing", () => {
  const reply = { newTimes: [LAST + 1], oldest: LAST - 1, full: false, incomplete: true };
  expect(offlineFill(SERVER, reply)).toEqual({ kind: "missing" });
});

test("a last Line with honk's clock: History within 2 seconds of it counts as the same time", () => {
  // The server's clock is 1.5 s behind honk's: the Replay of the last Line says LAST - 1500.
  const covering = { newTimes: [LAST - 1000], oldest: LAST - 1500, full: true, incomplete: false };
  expect(offlineFill(LOCAL, covering)).toEqual({ kind: "filled", lines: 1 });
  // The server's clock is 1.5 s ahead: the full page still reaches the last Line.
  const ahead = { newTimes: [], oldest: LAST + 1500, full: true, incomplete: false };
  expect(offlineFill(LOCAL, ahead)).toEqual({ kind: "filled", lines: 0 });
});

test("a failed request leaves Lines missing", () => {
  expect(offlineFill(SERVER, "failed")).toEqual({ kind: "missing" });
});

test("a last Line with the server's clock: times compare exactly", () => {
  const justAfter = { newTimes: [LAST + 1500], oldest: LAST + 1500, full: true, incomplete: false };
  expect(offlineFill(SERVER, justAfter)).toEqual({ kind: "missing" });
});

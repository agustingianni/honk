import { expect, test } from "bun:test";
import type { ChatMessage, OfflineSpan } from "../types.ts";
import { dayLabel } from "./dayDivider.ts";
import { type DividerMark, dividers } from "./dividers.ts";

const NOW = new Date(2026, 10, 27, 15, 0);
const at = (h: number, m: number) => new Date(2026, 10, 27, h, m);
const offlineOnly = (marks: readonly DividerMark[] | undefined) => marks?.filter((m) => m.kind === "offline");

let nextId = 0;
function line(time: Date): ChatMessage {
  return { id: String(++nextId), kind: "message", from: "alice", text: "hi", timestamp: time };
}

test("an offline time between two Lines puts one marker above the first Line after the drop", () => {
  const lines = [line(at(14, 2)), line(at(14, 42))];
  const offline: OfflineSpan[] = [{ from: at(14, 3), to: at(14, 41) }];
  expect(dividers(lines, { now: NOW, offline })).toEqual([
    [],
    [{ kind: "offline", label: "offline 14:03 - 14:41" }],
    [],
  ]);
});

test("while still offline, the marker goes after the last Line and says since when", () => {
  const lines = [line(at(14, 2))];
  expect(dividers(lines, { now: NOW, offline: [{ from: at(14, 3) }] })).toEqual([
    [],
    [{ kind: "offline", label: "offline since 14:03" }],
  ]);
});

test("a Buffer with no Line from before the drop shows no marker", () => {
  const offline: OfflineSpan[] = [{ from: at(14, 3), to: at(14, 41) }];
  expect(dividers([], { now: NOW, offline })).toEqual([[]]);
  expect(dividers([line(at(14, 42))], { now: NOW, offline })).toEqual([[], []]);
});

test("several drops with no Line between them show as one marker", () => {
  const lines = [line(at(14, 2)), line(at(14, 50))];
  const offline: OfflineSpan[] = [
    { from: at(14, 3), to: at(14, 10) },
    { from: at(14, 12), to: at(14, 41) },
  ];
  expect(dividers(lines, { now: NOW, offline })[1]).toEqual([{ kind: "offline", label: "offline 14:03 - 14:41" }]);
});

test("after /disconnect the marker says how to connect again", () => {
  const offline: OfflineSpan[] = [{ from: at(14, 3), manual: true }];
  expect(dividers([line(at(14, 2))], { now: NOW, offline })[1]).toEqual([
    { kind: "offline", label: "offline since 14:03, /connect to reconnect" },
  ]);
});

test("an offline time across midnight names both days", () => {
  const lines = [line(new Date(2026, 10, 26, 23, 40)), line(at(0, 20))];
  const offline: OfflineSpan[] = [{ from: new Date(2026, 10, 26, 23, 50), to: at(0, 10) }];
  expect(offlineOnly(dividers(lines, { now: NOW, offline })[1])).toEqual([
    { kind: "offline", label: "offline Nov 26 23:50 - Nov 27 00:10" },
  ]);
  // Still offline since yesterday.
  const open: OfflineSpan[] = [{ from: new Date(2026, 10, 26, 23, 50) }];
  expect(dividers(lines.slice(0, 1), { now: NOW, offline: open })[1]).toEqual([
    { kind: "offline", label: "offline since Nov 26 23:50" },
  ]);
});

test("a day divider goes where the date changes, and above a first Line from another day", () => {
  const lines = [line(new Date(2026, 10, 26, 9, 0)), line(new Date(2026, 10, 26, 23, 59)), line(at(0, 1))];
  expect(dividers(lines, { now: NOW })).toEqual([
    [{ kind: "day", label: dayLabel(lines[0]!.timestamp, NOW) }],
    [],
    [{ kind: "day", label: dayLabel(lines[2]!.timestamp, NOW) }],
    [],
  ]);
});

test("the new marker goes above the first unread Line", () => {
  const lines = [line(at(14, 0)), line(at(14, 1))];
  expect(dividers(lines, { now: NOW, firstUnreadId: lines[1]!.id })).toEqual([[], [{ kind: "new" }], []]);
});

test("above one Line, the day comes first, then offline, then new", () => {
  const lines = [line(new Date(2026, 10, 26, 23, 40)), line(at(0, 20))];
  const offline: OfflineSpan[] = [{ from: new Date(2026, 10, 26, 23, 50), to: at(0, 10) }];
  const marks = dividers(lines, { now: NOW, offline, firstUnreadId: lines[1]!.id })[1]!;
  expect(marks.map((mark) => mark.kind)).toEqual(["day", "offline", "new"]);
});

test("History Lines sit by their time: before the drop above the marker, from the offline time below it", () => {
  const lines = [line(at(14, 1)), line(at(14, 2)), line(at(14, 20)), line(at(14, 42))];
  const offline: OfflineSpan[] = [{ from: at(14, 3), to: at(14, 41) }];
  const marks = dividers(lines, { now: NOW, offline });
  expect(marks.findIndex((above) => above.length > 0)).toBe(2);
});

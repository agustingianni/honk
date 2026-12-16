import { expect, test } from "bun:test";
import type { ChatMessage, OfflineTime } from "../types.ts";
import { dayLabel } from "./dayDivider.ts";
import { type DividerMark, dividers } from "./dividers.ts";

const NOW = new Date(2026, 10, 27, 15, 0);
const at = (h: number, m: number) => new Date(2026, 10, 27, h, m);
const offlineOnly = (marks: readonly DividerMark[] | undefined) => marks?.filter((m) => m.kind === "offline");

let nextId = 0;
function line(time: Date): ChatMessage {
  return { id: String(++nextId), kind: "message", from: "alice", text: "hi", timestamp: time.getTime(), timeFromServer: false };
}

/** An offline time that started after the Line `last`. */
function span(last: ChatMessage, from: Date, rest: Partial<OfflineTime> = {}): OfflineTime {
  return { from, after: [last.id], ...rest };
}

const honk = (offline: OfflineTime[], firstUnreadId?: string) => ({ now: NOW, offline, firstUnreadId });

test("an offline time puts one marker after the last Line from before the drop", () => {
  const lines = [line(at(14, 2)), line(at(14, 42))];
  expect(dividers(lines, honk([span(lines[0]!, at(14, 3), { to: at(14, 41) })]))).toEqual([
    [],
    [{ kind: "offline", label: "offline 14:03 - 14:41" }],
    [],
  ]);
});

test("while still offline, the marker goes after the last Line and says since when", () => {
  const lines = [line(at(14, 2))];
  expect(dividers(lines, honk([span(lines[0]!, at(14, 3))]))).toEqual([
    [],
    [{ kind: "offline", label: "offline since 14:03" }],
  ]);
});

test("a Buffer that had no Line at the drop shows no marker", () => {
  // A channel joined after the reconnect, even when History brings Lines from before it.
  const lines = [line(at(14, 1)), line(at(14, 42))];
  const elsewhere: OfflineTime = { from: at(14, 3), to: at(14, 41), after: ["a Line of #rust"] };
  expect(dividers(lines, honk([elsewhere]))).toEqual([[], [], []]);
});

test("the marker follows its Line even when the server clock is ahead of honk's", () => {
  // The server says 14:45 for a Line honk got before it lost the connection at 14:04.
  const lines = [line(at(14, 2)), line(at(14, 45)), line(at(14, 50))];
  const marks = dividers(lines, honk([span(lines[1]!, at(14, 4), { to: at(14, 20) })]));
  expect(marks.findIndex((above) => above.length > 0)).toBe(2);
});

test("History Lines sit by their time: before the drop above the marker, from the offline time below it", () => {
  // History put 14:01 before the last Line and 14:20 after it.
  const lines = [line(at(14, 1)), line(at(14, 2)), line(at(14, 20)), line(at(14, 42))];
  const marks = dividers(lines, honk([span(lines[1]!, at(14, 3), { to: at(14, 41) })]));
  expect(marks.findIndex((above) => above.length > 0)).toBe(2);
});

test("several drops with no Line between them show as one marker", () => {
  const lines = [line(at(14, 2)), line(at(14, 50))];
  const offline = [span(lines[0]!, at(14, 3), { to: at(14, 10) }), span(lines[0]!, at(14, 12), { to: at(14, 41) })];
  expect(dividers(lines, honk(offline))[1]).toEqual([{ kind: "offline", label: "offline 14:03 - 14:41" }]);
});

test("while honk waits for /connect, the marker says how to connect again", () => {
  const lines = [line(at(14, 2))];
  const input = { ...honk([span(lines[0]!, at(14, 3))]), waitsForConnect: true };
  expect(dividers(lines, input)[1]).toEqual([
    { kind: "offline", label: "offline since 14:03, /connect to reconnect" },
  ]);
});

test("an offline time across midnight names both days", () => {
  const lines = [line(new Date(2026, 10, 26, 23, 40)), line(at(0, 20))];
  const closed = span(lines[0]!, new Date(2026, 10, 26, 23, 50), { to: at(0, 10) });
  expect(offlineOnly(dividers(lines, honk([closed]))[1])).toEqual([
    { kind: "offline", label: "offline Nov 26 23:50 - Nov 27 00:10" },
  ]);
  // Still offline since yesterday.
  const open = span(lines[0]!, new Date(2026, 10, 26, 23, 50));
  expect(dividers(lines.slice(0, 1), honk([open]))[1]).toEqual([
    { kind: "offline", label: "offline since Nov 26 23:50" },
  ]);
});

test("a day divider goes where the date changes, and above a first Line from another day", () => {
  const lines = [line(new Date(2026, 10, 26, 9, 0)), line(new Date(2026, 10, 26, 23, 59)), line(at(0, 1))];
  expect(dividers(lines, { now: NOW })).toEqual([
    [{ kind: "day", label: dayLabel(new Date(lines[0]!.timestamp), NOW) }],
    [],
    [{ kind: "day", label: dayLabel(new Date(lines[2]!.timestamp), NOW) }],
    [],
  ]);
});

test("the new marker goes above the first unread Line", () => {
  const lines = [line(at(14, 0)), line(at(14, 1))];
  expect(dividers(lines, { now: NOW, firstUnreadId: lines[1]!.id })).toEqual([[], [{ kind: "new", label: "new" }], []]);
});

test("above one Line, the day comes first, then offline, then new", () => {
  const lines = [line(new Date(2026, 10, 26, 23, 40)), line(at(0, 20))];
  const offline = [span(lines[0]!, new Date(2026, 10, 26, 23, 50), { to: at(0, 10) })];
  const marks = dividers(lines, honk(offline, lines[1]!.id))[1]!;
  expect(marks.map((mark) => mark.kind)).toEqual(["day", "offline", "new"]);
});

test("after History came, the marker says how many Lines it brought, or that some may be missing", () => {
  const lines = [line(at(14, 2)), line(at(14, 42))];
  const label = (filled: OfflineTime["filled"]) =>
    dividers(lines, honk([span(lines[0]!, at(14, 3), { to: at(14, 41), filled })]))[1]![0]!.label;
  const last = lines[0]!.id;
  expect(label({ [last]: { kind: "filled", lines: 12 } })).toBe("offline 14:03 - 14:41, 12 lines from History");
  expect(label({ [last]: { kind: "filled", lines: 1 } })).toBe("offline 14:03 - 14:41, 1 line from History");
  expect(label({ [last]: { kind: "filled", lines: 0 } })).toBe("offline 14:03 - 14:41, nothing missed");
  expect(label({ [last]: { kind: "missing" } })).toBe("offline 14:03 - 14:41, lines may be missing");
  // Still waiting for the reply, or a result for another Buffer: only the times.
  expect(label(undefined)).toBe("offline 14:03 - 14:41");
  expect(label({ other: { kind: "missing" } })).toBe("offline 14:03 - 14:41");
});

test("with timeGaps, a time divider goes above a Line that comes 15 minutes or more after the one before", () => {
  const lines = [line(at(14, 0)), line(at(14, 14)), line(at(14, 29)), line(at(14, 30))];
  expect(dividers(lines, { now: NOW, timeGaps: true })).toEqual([
    [],
    [],
    [{ kind: "time", label: "14:29" }],
    [],
    [],
  ]);
  // A wide terminal shows the time on each line, so no divider.
  expect(dividers(lines, { now: NOW }).flat()).toEqual([]);
});

test("a day divider takes the place of a time divider", () => {
  const lines = [line(new Date(2026, 10, 26, 23, 0)), line(at(9, 0))];
  expect(dividers(lines, { now: NOW, timeGaps: true })[1]).toEqual([{ kind: "day", label: dayLabel(at(9, 0), NOW) }]);
});

test("with timeGaps, the new divider says when the first unread Line came, in place of a time divider", () => {
  const lines = [line(at(14, 0)), line(at(14, 20)), line(at(14, 21))];
  const unreadAt = (id: string, timeGaps: boolean) => dividers(lines, { now: NOW, firstUnreadId: id, timeGaps });
  // 20 quiet minutes before the first unread Line: one divider, not two.
  expect(unreadAt(lines[1]!.id, true)[1]).toEqual([{ kind: "new", label: "new since 14:20" }]);
  expect(unreadAt(lines[2]!.id, true)[2]).toEqual([{ kind: "new", label: "new since 14:21" }]);
  // A wide terminal shows the time on each line.
  expect(unreadAt(lines[2]!.id, false)[2]).toEqual([{ kind: "new", label: "new" }]);
});

test("with timeGaps, the quiet counts from the last thing said, and an Event gets no time divider", () => {
  const join = (time: Date): ChatMessage => ({ ...line(time), kind: "join", from: undefined, text: "bob joined" });
  const lines = [line(at(14, 0)), join(at(14, 20)), join(at(14, 50)), line(at(14, 55))];
  expect(dividers(lines, { now: NOW, timeGaps: true })).toEqual([[], [], [], [{ kind: "time", label: "14:55" }], []]);
});

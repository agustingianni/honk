import { describe, expect, test } from "bun:test";
import { fakeClock } from "../fakeClock.ts";
import { nameKey } from "./protocol/casemapping.ts";
import type { MentionEvent } from "../notify.ts";
import type { ChatMessage } from "../types.ts";
import {
  dmTargets,
  isMissedLine,
  MISSED_MARGIN_MS,
  MISSED_TARGETS_PAGES,
  MissedLines,
  type MissedWindow,
  nextTargetsFrom,
} from "./missed.ts";

const SINCE = Date.parse("2026-11-26T22:00:00Z");

const window: MissedWindow = {
  since: SINCE,
  nick: "goose",
  buffers: new Set(["#honk", "alice"]),
};

function line(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: "1",
    kind: "message",
    from: "alice",
    text: "goose: you there?",
    timestamp: SINCE + 60_000,
    timeFromServer: false,
    isHistory: true,
    ...overrides,
  };
}

describe("isMissedLine", () => {
  test("a history line newer than the window is missed", () => {
    expect(isMissedLine(window, "#honk", line())).toBe(true);
  });

  test("a line a little before the window still counts, for clock differences", () => {
    const at = (ms: number) => line({ timestamp: SINCE + ms });
    expect(isMissedLine(window, "#honk", at(-MISSED_MARGIN_MS))).toBe(true);
    expect(isMissedLine(window, "#honk", at(-MISSED_MARGIN_MS - 1))).toBe(false);
  });

  test.each([
    ["no window (first connect)", undefined, "#honk", line()],
    ["a live line", window, "#honk", line({ isHistory: false })],
    ["your own line", window, "#honk", line({ isSelf: true })],
    ["a notice", window, "#honk", line({ kind: "notice" })],
    ["a join", window, "#honk", line({ kind: "join" })],
    ["a channel joined after the drop", window, "#new", line()],
    ["Ergo's replayed join", window, "#honk", line({ from: "HistServ", text: "goose_ joined the channel" })],
  ] as const)("not missed: %s", (_name, win, buffer, msg) => {
    expect(isMissedLine(win, buffer, msg)).toBe(false);
  });

  test("an action is missed like a message", () => {
    expect(isMissedLine(window, "#honk", line({ kind: "action" }))).toBe(true);
  });
});

describe("dmTargets", () => {
  const rfc1459 = (name: string) => nameKey(name, "rfc1459");
  const ascii = (name: string) => nameKey(name, "ascii");

  const target = (name: string) => ({
    command: "CHATHISTORY",
    params: ["TARGETS", name, "timestamp=2026-11-26T22:02:00.000Z"],
  });

  test("lists the nicks and leaves out channels", () => {
    const lines = [target("alice"), target("#honk"), target("bob")];
    expect(dmTargets(lines, ["goose"], rfc1459, "#&")).toEqual(["alice", "bob"]);
  });

  test("leaves out your own nicks, old and new", () => {
    const lines = [target("Goose"), target("goose_"), target("alice")];
    expect(dmTargets(lines, ["goose", "goose_"], rfc1459, "#&")).toEqual(["alice"]);
  });

  test("lists a nick once, as the server's casemapping folds it", () => {
    expect(dmTargets([target("alice"), target("Alice")], ["goose"], rfc1459, "#&")).toEqual(["alice"]);
    expect(dmTargets([target("bob^"), target("Bob~")], ["goose"], rfc1459, "#&")).toEqual(["bob^"]);
    expect(dmTargets([target("bob^"), target("Bob~")], ["goose"], ascii, "#&")).toEqual([
      "bob^",
      "Bob~",
    ]);
  });

  test("ignores other lines", () => {
    expect(
      dmTargets(
        [
          { command: "PRIVMSG", params: ["goose", "hi"] },
          { command: "CHATHISTORY", params: ["LATEST", "alice"] },
          { command: "CHATHISTORY", params: ["TARGETS"] },
        ],
        ["goose"],
        rfc1459,
        "#&",
      ),
    ).toEqual([]);
  });
});

describe("nextTargetsFrom", () => {
  const T = Date.parse("2026-11-26T22:00:05Z");
  const page = (n: number, time = T) => Array.from({ length: n }, () => ({ time }));

  test("a full page goes on from the latest time it named", () => {
    expect(nextTargetsFrom([...page(49, SINCE + 1), { time: T }], { from: SINCE, limit: 50, pages: 1 })).toBe(T);
  });

  test("a page that is not full is the last", () => {
    expect(nextTargetsFrom(page(12), { from: SINCE, limit: 50, pages: 1 })).toBeUndefined();
  });

  test("a full page with no time later than its start is the last, so a server that repeats it can't loop", () => {
    expect(nextTargetsFrom(page(50, SINCE), { from: SINCE, limit: 50, pages: 1 })).toBeUndefined();
    expect(nextTargetsFrom(page(50).map(() => ({})), { from: SINCE, limit: 50, pages: 1 })).toBeUndefined();
  });

  test("the page cap ends it", () => {
    expect(nextTargetsFrom(page(50), { from: SINCE, limit: 50, pages: MISSED_TARGETS_PAGES - 1 })).toBe(T);
    expect(nextTargetsFrom(page(50), { from: SINCE, limit: 50, pages: MISSED_TARGETS_PAGES })).toBeUndefined();
  });
});

describe("MissedLines", () => {
  const mention = (text: string): MentionEvent => ({ serverId: "alpha", bufferName: "#honk", bufferKind: "channel", kind: "message", from: "alice", text, seen: false });

  test("waits 3 s after the last missed mention, so the History of every buffer goes in one report", () => {
    const clock = fakeClock();
    const reports: string[][] = [];
    const missed = new MissedLines({ report: (events) => reports.push(events.map((e) => e.text)) }, clock);
    missed.mention(mention("goose: one"));
    clock.advance(2_999);
    missed.mention(mention("goose: two"));
    clock.advance(2_999);
    expect(reports).toEqual([]);
    clock.advance(1);
    expect(reports).toEqual([["goose: one", "goose: two"]]);
    // The next batch starts empty.
    missed.mention(mention("goose: three"));
    clock.advance(3_000);
    expect(reports).toEqual([["goose: one", "goose: two"], ["goose: three"]]);
  });

  test("stop drops the batch that waits: a removed server reports nothing", () => {
    const clock = fakeClock();
    const reports: string[][] = [];
    const missed = new MissedLines({ report: (events) => reports.push(events.map((e) => e.text)) }, clock);
    missed.mention(mention("goose: one"));
    missed.stop();
    clock.advance(3_000);
    expect(reports).toEqual([]);
  });
});

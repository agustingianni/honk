import { expect, test } from "bun:test";
import { fakeClock } from "../fakeClock.ts";
import { Backfill, BACKFILL_SINCE, type BackfillPage, MAX_BACKFILL_LINES, START_AFTER_MS } from "./backfill.ts";

/**
 * A Backfill on a fake Log that holds `lines` per Buffer (each with the time of its
 * oldest Line), and a fake host that records what honk would send.
 */
function setup(opts: { done?: boolean; lines?: Record<string, { lines: number; oldest?: number }> } = {}) {
  const clock = fakeClock(Date.parse("2026-11-30T12:00:00Z"));
  const extents = new Map(Object.entries(opts.lines ?? {}));
  let done = opts.done ?? false;
  const sent: string[] = [];
  const pages: BackfillPage[] = [];
  const backfill = new Backfill(
    {
      backfilled: () => done,
      setBackfilled: () => {
        done = true;
      },
      extent: (_serverId, name) => extents.get(name) ?? { lines: 0 },
    },
    {
      askTargets: (_serverId, from, to) => {
        sent.push(`TARGETS ${new Date(from).toISOString()} ${to - clock.now()}`);
        return 3;
      },
      askPage: (_serverId, page) => {
        pages.push(page);
        sent.push(`${page.target} ${page.before === undefined ? "LATEST" : `BEFORE ${page.before}`} ${page.limit}`);
      },
      skip: (_serverId, name) => name === "goose",
    },
    clock,
  );
  /** A page came back with these server times (oldest first). */
  const answer = (times: number[], lines = times.length) =>
    backfill.pageEnded("net", pages.at(-1)!, { times, lines });
  const add = (name: string, n: number, oldest: number) => {
    const e = extents.get(name) ?? { lines: 0 };
    extents.set(name, { lines: e.lines + n, oldest: Math.min(e.oldest ?? Infinity, oldest) });
  };
  return { backfill, clock, sent, pages, answer, add, done: () => done };
}

test("once the connection settles, a Network with no backfill yet asks who has History", () => {
  const { backfill, clock, sent } = setup();
  backfill.ready("net");
  clock.advance(START_AFTER_MS - 1);
  expect(sent).toEqual([]);
  clock.advance(1);
  expect(BACKFILL_SINCE).toBe(Date.parse("2000-01-01T00:00:00.000Z"));
  expect(sent).toEqual([`TARGETS 2000-01-01T00:00:00.000Z ${60 * 60 * 1000}`]);
});

test("each target pages back from the oldest Line the Log has, until a page is empty; then the Network is done", () => {
  // #honk has the 50 Lines of its join; dave has nothing in the Log.
  const { backfill, clock, sent, answer, done } = setup({ lines: { "#honk": { lines: 50, oldest: 5000 } } });
  backfill.ready("net");
  clock.advance(START_AFTER_MS);
  backfill.targetsCame("net", [
    { name: "#honk", time: 9000 },
    { name: "dave", time: 9500 },
  ]);
  expect(sent.slice(1)).toEqual(["#honk BEFORE 5001 100"]);
  answer([3000, 4000]);
  expect(sent.at(-1)).toBe("#honk BEFORE 3001 100");
  answer([]);
  expect(sent.at(-1)).toBe("dave LATEST 100");
  answer([7000, 9500]);
  expect(sent.at(-1)).toBe("dave BEFORE 7001 100");
  expect(done()).toBe(false);
  answer([]);
  expect(sent).toHaveLength(5);
  expect(done()).toBe(true);
});

test("a Network already backfilled asks nothing", () => {
  const { backfill, clock, sent } = setup({ done: true });
  backfill.ready("net");
  clock.advance(START_AFTER_MS);
  expect(sent).toEqual([]);
});

test("a Buffer stops at MAX_BACKFILL_LINES: the last page asks only for what is left, and a full Buffer asks nothing", () => {
  const { backfill, clock, sent, answer, add, done } = setup({
    lines: {
      "#big": { lines: MAX_BACKFILL_LINES - 150, oldest: 100_000 },
      "#full": { lines: MAX_BACKFILL_LINES, oldest: 100_000 },
    },
  });
  backfill.ready("net");
  clock.advance(START_AFTER_MS);
  backfill.targetsCame("net", [
    { name: "#full", time: 200_000 },
    { name: "#big", time: 200_000 },
  ]);
  expect(sent.slice(1)).toEqual(["#big BEFORE 100001 100"]);
  add("#big", 100, 90_000);
  answer([90_000, 95_000], 100);
  expect(sent.at(-1)).toBe("#big BEFORE 90001 50");
  add("#big", 50, 80_000);
  answer([80_000, 85_000], 50);
  expect(sent).toHaveLength(3);
  expect(done()).toBe(true);
});

test("a full reply to TARGETS asks for the next page of targets from its latest time; your own nick is left out", () => {
  // The fake host sends TARGETS with a limit of 3.
  const { backfill, clock, sent, answer } = setup();
  const t = (s: number) => Date.parse("2026-11-01T00:00:00Z") + s * 1000;
  backfill.ready("net");
  clock.advance(START_AFTER_MS);
  backfill.targetsCame("net", [
    { name: "#a", time: t(1) },
    { name: "goose", time: t(2) },
    { name: "#b", time: t(3) },
  ]);
  expect(sent.at(-1)).toBe(`TARGETS ${new Date(t(3)).toISOString()} ${60 * 60 * 1000}`);
  // The page starts at #b's time, so #b may come again.
  backfill.targetsCame("net", [
    { name: "#b", time: t(3) },
    { name: "dave", time: t(4) },
  ]);
  expect(sent.at(-1)).toBe("#a LATEST 100");
  answer([]);
  expect(sent.at(-1)).toBe("#b LATEST 100");
  answer([]);
  expect(sent.at(-1)).toBe("dave LATEST 100");
});

test("a FAIL or a page honk cut short ends that target, and the others go on", () => {
  const { backfill, clock, sent, pages, done } = setup();
  backfill.ready("net");
  clock.advance(START_AFTER_MS);
  backfill.targetsCame("net", [
    { name: "NickServ", time: Date.now() },
    { name: "#cut", time: Date.now() },
  ]);
  backfill.pageFailed("net", pages.at(-1)!);
  expect(sent.at(-1)).toBe("#cut LATEST 100");
  backfill.pageEnded("net", pages.at(-1)!, { times: [1000], lines: 1, incomplete: true });
  expect(sent).toHaveLength(3);
  expect(done()).toBe(true);
});

test("a FAIL for TARGETS, or a lost connection, leaves the Network to the next start", () => {
  const { backfill, clock, sent, pages, answer, done } = setup();
  backfill.ready("net");
  clock.advance(START_AFTER_MS);
  backfill.targetsFailed("net");
  expect(sent).toHaveLength(1);

  backfill.ready("net");
  clock.advance(START_AFTER_MS);
  backfill.targetsCame("net", [{ name: "#honk", time: Date.now() }]);
  backfill.stop("net");
  answer([]);
  backfill.pageFailed("net", pages.at(-1)!);
  expect(sent).toHaveLength(3);
  expect(done()).toBe(false);
});

import { expect, test } from "bun:test";
import { fakeClock } from "../fakeClock.ts";
import { Backfill, type BackfillPage, type BackfillTarget, MAX_BACKFILL_LINES, START_AFTER_MS } from "./backfill.ts";

/**
 * A Backfill on a fake Log that holds `lines` per Buffer (each with the time of its
 * oldest Line), and a fake host that records what honk would send.
 */
function setup(
  opts: {
    done?: boolean;
    lines?: Record<string, { lines: number; oldest?: number }>;
    /** Chat retention: the Log keeps nothing older than this. */
    keepsSince?: number;
  } = {},
) {
  const clock = fakeClock(Date.parse("2026-11-30T12:00:00Z"));
  const extents = new Map(Object.entries(opts.lines ?? {}));
  let done = opts.done ?? false;
  /** While false, the Log can't tell how much it has (a failed read, or writes that fail). */
  let readable = true;
  const sent: string[] = [];
  const pages: BackfillPage[] = [];
  const backfill = new Backfill(
    {
      backfilled: () => done,
      setBackfilled: () => {
        done = true;
      },
      extent: (_serverId, name) => (readable ? (extents.get(name) ?? { lines: 0 }) : undefined),
      keepsSince: () => opts.keepsSince,
    },
    {
      askTargets: (_serverId, from, to) => {
        sent.push(`TARGETS ${new Date(from).toISOString()} ${to - clock.now()}`);
      },
      askPage: (_serverId, page) => {
        pages.push(page);
        sent.push(`${page.target} ${page.before === undefined ? "LATEST" : `BEFORE ${page.before}`} ${page.limit}`);
      },
      skip: (_serverId, name) => name === "goose",
      key: (_serverId, name) => name.toLowerCase(),
    },
    { clock },
  );
  /** A page came back with these server times (oldest first). */
  const answer = (times: number[], lines = times.length) =>
    backfill.pageEnded("net", pages.at(-1)!, { times, lines });
  const add = (name: string, n: number, oldest: number) => {
    const e = extents.get(name) ?? { lines: 0 };
    extents.set(name, { lines: e.lines + n, oldest: Math.min(e.oldest ?? Infinity, oldest) });
  };
  /** The replies to TARGETS: `list`, then a page that names nothing new, which ends the list. */
  const targets = (list: BackfillTarget[]) => {
    backfill.targetsCame("net", list);
    backfill.targetsCame("net", []);
  };
  const unreadable = () => {
    readable = false;
  };
  return { backfill, clock, sent, pages, answer, add, targets, unreadable, done: () => done };
}

test("once the connection settles, a Network with no backfill yet asks who has History", () => {
  const { backfill, clock, sent } = setup();
  backfill.ready("net");
  clock.advance(START_AFTER_MS - 1);
  expect(sent).toEqual([]);
  clock.advance(1);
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

test("while a reply to TARGETS names new targets, honk asks for more from its latest time; your own nick is left out", () => {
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
  expect(sent.at(-1)).toBe(`TARGETS ${new Date(t(4)).toISOString()} ${60 * 60 * 1000}`);
  backfill.targetsCame("net", [{ name: "dave", time: t(4) }]);
  expect(sent.at(-1)).toBe("#a LATEST 100");
  answer([]);
  expect(sent.at(-1)).toBe("#b LATEST 100");
  answer([]);
  expect(sent.at(-1)).toBe("dave LATEST 100");
});

test("a FAIL, a page honk cut short, or a page with no times ends that target for now: the others go on, and the next start tries again", () => {
  const { backfill, clock, sent, pages, targets, done } = setup();
  backfill.ready("net");
  clock.advance(START_AFTER_MS);
  targets([
    { name: "NickServ", time: clock.now() },
    { name: "#cut", time: clock.now() },
    { name: "#untimed", time: clock.now() },
    { name: "#fine", time: clock.now() },
  ]);
  backfill.pageFailed("net", pages.at(-1)!);
  expect(sent.at(-1)).toBe("#cut LATEST 100");
  backfill.pageEnded("net", pages.at(-1)!, { times: [1000], lines: 1, incomplete: true });
  expect(sent.at(-1)).toBe("#untimed LATEST 100");
  backfill.pageEnded("net", pages.at(-1)!, { times: [], lines: 5 });
  expect(sent.at(-1)).toBe("#fine LATEST 100");
  backfill.pageEnded("net", pages.at(-1)!, { times: [], lines: 0 });
  expect(sent).toHaveLength(6);
  expect(done()).toBe(false);
});

test("when the Log can't tell how much it holds, the backfill stops and is not done", () => {
  const { backfill, clock, sent, answer, targets, unreadable, done } = setup();
  backfill.ready("net");
  clock.advance(START_AFTER_MS);
  targets([
    { name: "#a", time: clock.now() },
    { name: "#b", time: clock.now() },
  ]);
  unreadable();
  answer([1000]);
  expect(sent).toHaveLength(3);
  expect(done()).toBe(false);
});

test("paging stops at the Log's retention: older Lines would only be removed again", () => {
  const keepsSince = Date.parse("2026-11-01T00:00:00Z");
  const { backfill, clock, sent, answer, targets, done } = setup({ keepsSince });
  backfill.ready("net");
  clock.advance(START_AFTER_MS);
  targets([{ name: "#a", time: clock.now() }]);
  answer([keepsSince + 1000]);
  expect(sent.at(-1)).toBe(`#a BEFORE ${keepsSince + 1001} 100`);
  answer([keepsSince - 1000, keepsSince + 500]);
  expect(sent).toHaveLength(4);
  expect(done()).toBe(true);
});

test("a target two TARGETS pages name in different case is paged once", () => {
  const { backfill, clock, sent, answer } = setup();
  const t = Date.parse("2026-11-01T00:00:00Z");
  backfill.ready("net");
  clock.advance(START_AFTER_MS);
  backfill.targetsCame("net", [
    { name: "#a", time: t },
    { name: "#b", time: t + 1 },
    { name: "#Honk", time: t + 2 },
  ]);
  backfill.targetsCame("net", [{ name: "#honk", time: t + 2 }]);
  for (let i = 0; i < 3; i++) answer([]);
  expect(sent.slice(2)).toEqual(["#a LATEST 100", "#b LATEST 100", "#Honk LATEST 100"]);
});

test("a FAIL for TARGETS, or a lost connection, leaves the Network to the next start", () => {
  const { backfill, clock, sent, pages, answer, targets, done } = setup();
  backfill.ready("net");
  clock.advance(START_AFTER_MS);
  // A FAIL for TARGETS stops the run, as a lost connection does.
  backfill.stop("net");
  backfill.targetsCame("net", [{ name: "#honk", time: clock.now() }]);
  expect(sent).toHaveLength(1);

  backfill.ready("net");
  clock.advance(START_AFTER_MS);
  targets([{ name: "#honk", time: clock.now() }]);
  backfill.stop("net");
  answer([]);
  backfill.pageFailed("net", pages.at(-1)!);
  expect(sent).toHaveLength(4);
  expect(done()).toBe(false);
});

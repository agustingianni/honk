/**
 * Every query the Log runs on `message` uses an index. A full read of the table costs
 * nothing in a test, so only the query plan shows it: in a Log of a million Lines, a
 * search that reads the whole table took 130 ms instead of 1 ms.
 *
 *   SEARCH message USING INDEX message_buffer_ts (buffer_id=? AND ts>?)   -> ok
 *   SEARCH message                                                         -> no index
 */
import { afterEach, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { fakeClock } from "../fakeClock.ts";
import { tempDir } from "../testTempDir.ts";
import { DEFAULT_LOG_SETTINGS, type Log, type LogLine, openLog } from "./log.ts";
import { parseSearch } from "./search.ts";

const T = Date.parse("2026-11-27T21:35:07.412Z");
const DAY = 24 * 60 * 60 * 1000;
const honk = { name: "#honk", kind: "channel" } as const;

let log: Log | undefined;
afterEach(() => log?.close());

const line = (text: string, extra: Partial<LogLine> = {}): LogLine => ({
  kind: "message",
  nick: "alice",
  text,
  time: T,
  timeFromServer: true,
  ...extra,
});

/** The SQL the Log gives bun:sqlite while `run` runs. */
function sqlOf(run: () => void): string[] {
  const seen = new Set<string>();
  const query = Database.prototype.query;
  const spy = spyOn(Database.prototype, "query").mockImplementation(function (this: Database, sql: string) {
    seen.add(sql);
    return query.call(this, sql);
  } as typeof query);
  try {
    run();
  } finally {
    spy.mockRestore();
  }
  return [...seen];
}

/** The steps of `sql`'s plan that read `message` (as itself or an alias) with no index. */
function stepsWithoutIndex(db: Database, sql: string): string[] {
  const plan = db.query(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[];
  return plan
    .map((p) => p.detail)
    .filter((d) => /^(SCAN|SEARCH) (message|m|h)\b/.test(d) && !d.includes(" USING "));
}

test("every query the Log runs on message uses an index", () => {
  const path = join(tempDir("plans"), "logs.db");
  const clock = fakeClock(T);
  const opened = openLog(path, { ...DEFAULT_LOG_SETTINGS, retentionDays: 30 }, { pid: 1000, clock });
  log = opened.log!;

  const sql = sqlOf(() => {
    const l = log!;
    l.setNetwork("libera", { display: "Libera" });
    for (let i = 0; i < 5; i++) {
      l.add("libera", honk, line(`the build is green ${i}`, { time: T - i * 1000, msgid: `m${i}` }));
    }
    l.add("libera", honk, line("", { kind: "join", nick: "bob", time: T - 60 * DAY }));
    l.add("libera", honk, line("old news", { time: T - 60 * DAY }));
    // From History: the Replay check reads the Lines around it.
    l.add("libera", honk, line("the build is green 0", { msgid: "m0", history: true }));
    l.add("libera", honk, line("the build is green 9", { msgid: "m9", history: true }));
    l.redact("libera", "m1", "alice", T);
    l.renameBuffer("libera", "#honk", "#honk2");
    l.flush();

    for (const text of ["build", "from:alice", "in:#honk2", "after:2026-11-01", "before:2026-12-01", "build from:alice"]) {
      const parsed = parseSearch(text);
      if ("error" in parsed) throw new Error(parsed.error);
      // A limit below the hits, so search also looks for Lines written late.
      l.search(parsed.query, 2);
    }
    const page = l.scrollback("libera", "#honk2", undefined, 2);
    l.scrollback("libera", "#honk2", page[0], 2);
    l.extent("libera", "#honk2");
    l.keepsSince();
    l.context(page[0]!.id);
    l.linesAfter(page[0]!.id, 10);
    l.pruneBatch(T);
  });

  const db = new Database(path, { readonly: true });
  const onMessage = sql.filter((s) => /\bmessage\b/.test(s) && /^\s*(SELECT|INSERT|UPDATE|DELETE|WITH)/i.test(s));
  // The exercise above reaches the queries this test is for.
  expect(onMessage.some((s) => s.includes("min(id)"))).toBe(true);
  expect(onMessage.some((s) => s.includes("DELETE FROM message WHERE id IN"))).toBe(true);
  expect(onMessage.some((s) => s.includes("server_ts BETWEEN"))).toBe(true);
  const slow = onMessage
    .map((s) => ({ sql: s.replace(/\s+/g, " ").trim(), steps: stepsWithoutIndex(db, s) }))
    .filter((r) => r.steps.length > 0);
  db.close();
  expect(slow).toEqual([]);
});

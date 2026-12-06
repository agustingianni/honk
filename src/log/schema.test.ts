import { expect, onTestFinished, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { tempDir } from "../testTempDir.ts";
import {
  checkSqlite,
  NewerSchemaError,
  prepare,
  SCHEMA_VERSION,
  sqlList,
  userVersion,
} from "./schema.ts";
import { parseSearch, SEARCH_LIMIT, searchLog } from "./search.ts";

/** What searchLog finds for `text`, as typed in the search box. */
function hits(db: Database, text: string, limit = SEARCH_LIMIT) {
  const parsed = parseSearch(text);
  if ("error" in parsed) throw new Error(parsed.error);
  return searchLog(db, parsed.query, limit).hits;
}

test("this SQLite can hold the Log", () => {
  expect(checkSqlite(new Database(":memory:"))).toBeUndefined();
});

test("prepare brings a new file to the current schema, with incremental vacuum", () => {
  const db = new Database(":memory:");
  prepare(db);
  expect(userVersion(db)).toBe(SCHEMA_VERSION);
  expect(db.query("PRAGMA auto_vacuum").get()).toEqual({ auto_vacuum: 2 });
  expect(db.query("PRAGMA journal_size_limit").get()).toEqual({ journal_size_limit: 16777216 });
  // A second prepare changes nothing.
  prepare(db);
  expect(userVersion(db)).toBe(SCHEMA_VERSION);
});

test("another honk that opens a new file while it is made sees no version in between", () => {
  const path = join(tempDir("schema"), "logs.db");
  const db = new Database(path, { create: true, strict: true });
  onTestFinished(() => db.close());
  // The moment the upgrade sets version 2, a second connection reads the version.
  let seen: unknown;
  const run = db.run.bind(db);
  db.run = ((sql: string, ...rest: never[]) => {
    if (sql === "PRAGMA user_version = 2") {
      const other = new Database(path, { readonly: true });
      try {
        seen = userVersion(other);
      } finally {
        other.close();
      }
    }
    return run(sql, ...rest);
  }) as typeof db.run;
  prepare(db);
  // Not 1: from 1 to 6, another honk would say it upgrades the Log.
  expect(seen).toBe(0);
  expect(userVersion(db)).toBe(SCHEMA_VERSION);
});

test("the upgrade to version 2 gives honk's time to a Line stuck far in the future, and keeps the old time aside", () => {
  const db = new Database(":memory:");
  prepare(db, 1);
  const year2099 = Date.parse("2099-01-01T00:00:00Z");
  const earlier = Date.parse("2026-11-01T00:00:00Z");
  db.run("INSERT INTO network (id, config_id, display, synced_until) VALUES (1, 'libera', 'Libera', ?)", [year2099]);
  db.run("INSERT INTO network (id, config_id, display, synced_until) VALUES (2, 'oftc', 'OFTC', ?)", [earlier]);
  db.run("INSERT INTO buffer (id, network_id, name, display, kind) VALUES (1, 1, '#honk', '#honk', 'channel')");
  for (const [text, ts] of [["from 2099", year2099], ["real", earlier]] as const) {
    db.run(
      "INSERT INTO message (buffer_id, ts, ts_server, kind, nick, text, plain) VALUES (1, ?, 1, 'message', 'alice', ?, ?)",
      [ts, text, text],
    );
  }
  const before = Date.now();
  prepare(db, 2);
  expect(userVersion(db)).toBe(2);
  const rows = db.query("SELECT text, ts, ts_server, server_ts FROM message ORDER BY id").all() as {
    text: string; ts: number; ts_server: number; server_ts: number | null;
  }[];
  expect(rows[1]).toEqual({ text: "real", ts: earlier, ts_server: 1, server_ts: null });
  expect(rows[0]).toMatchObject({ text: "from 2099", ts_server: 0, server_ts: year2099 });
  // A Sync marker stuck in the future (before #135) would never let History catch up.
  // Without a marker, honk starts that Network's sync over; a real one stays.
  expect(db.query("SELECT config_id, synced_until FROM network ORDER BY id").all()).toEqual([
    { config_id: "libera", synced_until: null },
    { config_id: "oftc", synced_until: earlier },
  ]);
  // The time of the upgrade.
  expect(rows[0]!.ts).toBeGreaterThanOrEqual(before);
  expect(rows[0]!.ts).toBeLessThanOrEqual(Date.now());
});

test("the upgrade to version 3 keeps a Network, with no mode syntax until a 005 brings it", () => {
  const db = new Database(":memory:");
  prepare(db, 2);
  db.run("INSERT INTO network (config_id, display, casemapping) VALUES ('libera', 'Libera', 'rfc1459')");
  prepare(db, 3);
  expect(userVersion(db)).toBe(3);
  expect(db.query("SELECT config_id, casemapping, prefix, chanmodes FROM network").all()).toEqual([
    { config_id: "libera", casemapping: "rfc1459", prefix: null, chanmodes: null },
  ]);
});

test("the upgrade to version 4 hides the passwords your Lines to NickServ left in the Log, and in its index", () => {
  const db = new Database(":memory:");
  prepare(db, 3);
  db.run("INSERT INTO network (id, config_id, display) VALUES (1, 'libera', 'Libera')");
  db.run("INSERT INTO buffer (id, network_id, name, display, kind) VALUES (1, 1, 'nickserv', 'NickServ', 'dm')");
  db.run("INSERT INTO buffer (id, network_id, name, display, kind) VALUES (2, 1, 'alice', 'alice', 'dm')");
  const add = (buffer: number, nick: string, self: number, text: string) =>
    db.run(
      "INSERT INTO message (buffer_id, ts, ts_server, kind, nick, text, plain, self) VALUES (?, 1, 1, 'message', ?, ?, ?, ?)",
      [buffer, nick, text, text, self],
    );
  add(1, "goose", 1, "IDENTIFY goose hunter2");
  add(1, "NickServ", 0, "You are now identified for goose.");
  add(2, "goose", 1, "REGISTER hunter3 is my plan");
  // From the nick you had before: not "self", and still yours.
  add(1, "goose_", 0, "GHOST goose hunter4");
  prepare(db, 4);
  expect(userVersion(db)).toBe(4);
  expect(db.query("SELECT text, plain FROM message ORDER BY id").all()).toEqual([
    { text: "IDENTIFY (hidden)", plain: "IDENTIFY (hidden)" },
    { text: "You are now identified for goose.", plain: "You are now identified for goose." },
    { text: "REGISTER hunter3 is my plan", plain: "REGISTER hunter3 is my plan" },
    { text: "GHOST (hidden)", plain: "GHOST (hidden)" },
  ]);
  const found = (word: string) =>
    db.query(`SELECT rowid FROM message_fts WHERE message_fts MATCH '"${word}"'`).all().length;
  expect(found("hunter2")).toBe(0);
  expect(found("hunter4")).toBe(0);
  expect(found("hidden")).toBe(2);
  expect(found("hunter3")).toBe(1);
  db.run("INSERT INTO message_fts (message_fts) VALUES ('integrity-check')");
});

test("the upgrade to version 5 keeps a Network with its Sync marker, and leaves it to backfill once (#243)", () => {
  const db = new Database(":memory:");
  prepare(db, 4);
  db.run("INSERT INTO network (config_id, display, synced_until) VALUES ('libera', 'Libera', 1234)");
  prepare(db, 5);
  expect(db.query("SELECT config_id, synced_until, backfilled_at FROM network").all()).toEqual([
    { config_id: "libera", synced_until: 1234, backfilled_at: null },
  ]);
});

test("the upgrade to version 6 keeps every Line, and search still finds them", () => {
  const db = new Database(":memory:");
  prepare(db, 5);
  db.run("INSERT INTO network (id, config_id, display) VALUES (1, 'libera', 'Libera')");
  db.run("INSERT INTO buffer (id, network_id, name, display, kind) VALUES (1, 1, '#honk', '#honk', 'channel')");
  const T = Date.parse("2026-11-27T12:00:00Z");
  const add = (ts: number, kind: string, nick: string, text: string, msgid: string | null) =>
    db.run(
      "INSERT INTO message (buffer_id, ts, ts_server, kind, nick, text, plain, msgid) VALUES (1, ?, 1, ?, ?, ?, ?, ?)",
      [ts, kind, nick, text, text, msgid],
    );
  add(T, "message", "alice", "the build is green", "m1");
  add(T + 1000, "join", "bob", "", null);
  add(T + 2000, "action", "bob", "waves at the build", "m2");
  add(T + 3000, "quit", "alice", "Ping timeout", null);
  const before = db.query("SELECT * FROM message ORDER BY id").all();

  prepare(db, 6);
  expect(userVersion(db)).toBe(6);
  expect(db.query("SELECT * FROM message ORDER BY id").all()).toEqual(before);
  const found = (text: string, limit?: number) => hits(db, text, limit).map((h) => h.time);
  expect(found("build")).toEqual([T + 2000, T]);
  // More hits than the limit: the newest one, by the time of each Line.
  expect(found("build", 1)).toEqual([T + 2000]);
  expect(found("from:alice")).toEqual([T]);
  // Days away from the Lines, so the test passes in every time zone.
  expect(found("after:2026-11-20")).toEqual([T + 2000, T]);
  expect(found("before:2026-11-20")).toEqual([]);
  // A msgid still keeps a second copy of its Line out.
  expect(() => add(T + 4000, "message", "alice", "again", "m1")).toThrow("UNIQUE");
});

test("the upgrade to version 7 keeps plain only where it differs from text, and search finds the same Lines", () => {
  const db = new Database(":memory:");
  prepare(db, 6);
  db.run("INSERT INTO network (id, config_id, display) VALUES (1, 'libera', 'Libera')");
  db.run("INSERT INTO buffer (id, network_id, name, display, kind) VALUES (1, 1, '#honk', '#honk', 'channel')");
  const T = Date.parse("2026-11-27T12:00:00Z");
  const add = (ts: number, kind: string, text: string, plain: string, redacted: number | null = null) =>
    db.run(
      `INSERT INTO message (buffer_id, ts, ts_server, kind, nick, text, plain, msgid, redacted_at)
       VALUES (1, ?, 1, ?, 'alice', ?, ?, ?, ?)`,
      [ts, kind, text, plain, `m${ts}`, redacted],
    );
  add(T, "message", "the build is green", "the build is green");
  // "failed" in red: \x03 starts a color, 04 is red.
  add(T + 1000, "message", "build \x0304failed\x03", "build failed");
  add(T + 2000, "join", "", "");
  add(T + 3000, "message", "a deleted build secret", "a deleted build secret", T + 3500);
  const before = db.query("SELECT * FROM message ORDER BY id").all() as Record<string, unknown>[];

  prepare(db, 7);
  expect(userVersion(db)).toBe(7);
  // The old table's pages went back to the disk.
  expect(db.query("PRAGMA freelist_count").get()).toEqual({ freelist_count: 0 });
  const after = db.query("SELECT * FROM message ORDER BY id").all() as Record<string, unknown>[];
  expect(after.map((r) => r.plain)).toEqual([null, "build failed", null, null]);
  expect(after.map(({ plain: _, ...rest }) => rest)).toEqual(before.map(({ plain: _, ...rest }) => rest));

  const found = (text: string) => hits(db, text).map((h) => h.text.map((p) => p.text).join(""));
  expect(found("build")).toEqual(["build failed", "the build is green"]);
  expect(found("failed")).toEqual(["build failed"]);
  expect(found("secret")).toEqual([]);
  // A search with only a filter shows the text without formatting too.
  expect(found("from:alice")).toEqual(["build failed", "the build is green"]);
  db.run("INSERT INTO message_fts (message_fts) VALUES ('integrity-check')");

  // The index still follows each change.
  add(T + 4000, "notice", "build \x02fixed\x02", "build fixed");
  add(T + 5000, "message", "build again", "build again");
  expect(found("build")).toEqual(["build again", "build fixed", "build failed", "the build is green"]);
  db.run("UPDATE message SET redacted_at = ? WHERE ts = ?", [T + 6000, T + 5000]);
  db.run("DELETE FROM message WHERE ts = ?", [T]);
  db.run("UPDATE message SET text = 'build (hidden)', plain = NULL WHERE ts = ?", [T + 4000]);
  expect(found("build")).toEqual(["build (hidden)", "build failed"]);
  expect(found("fixed")).toEqual([]);
  db.run("INSERT INTO message_fts (message_fts) VALUES ('integrity-check')");
});

test("prepare refuses a file from a newer honk", () => {
  const db = new Database(":memory:");
  db.run(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
  expect(() => prepare(db)).toThrow(NewerSchemaError);
});

test("sqlList quotes each kind", () => {
  expect(sqlList(["join", "part"])).toBe("'join', 'part'");
});

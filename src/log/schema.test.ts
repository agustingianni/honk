import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  checkSqlite,
  NewerSchemaError,
  prepare,
  SCHEMA_VERSION,
  sqlList,
  userVersion,
} from "./schema.ts";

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
  prepare(db);
  expect(userVersion(db)).toBe(3);
  expect(db.query("SELECT config_id, casemapping, prefix, chanmodes FROM network").all()).toEqual([
    { config_id: "libera", casemapping: "rfc1459", prefix: null, chanmodes: null },
  ]);
});

test("prepare refuses a file from a newer honk", () => {
  const db = new Database(":memory:");
  db.run(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
  expect(() => prepare(db)).toThrow(NewerSchemaError);
});

test("sqlList quotes each kind", () => {
  expect(sqlList(["join", "part"])).toBe("'join', 'part'");
});

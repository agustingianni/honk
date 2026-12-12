import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  chmodSync,
  closeSync,
  mkdirSync,
  openSync,
  renameSync,
  statSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { fakeClock } from "../fakeClock.ts";
import { HistoryBatch } from "../irc/replay.ts";
import {
  BUFFER_ID_CACHE,
  DAMAGED_HELP,
  DEFAULT_LOG_SETTINGS,
  defaultLogPath,
  type LogLine,
  type LogSettings,
  type Log,
  openLog,
} from "./log.ts";
import { prepare, SCHEMA_VERSION, userVersion } from "./schema.ts";
import { LogScheduler } from "./scheduler.ts";
import { tempDir } from "../testTempDir.ts";

let dir: string;
let path: string;
const opened: Log[] = [];

beforeEach(() => {
  dir = tempDir("log");
  path = join(dir, "honk", "logs.db");
});

afterEach(() => {
  for (const log of opened.splice(0)) log.close();
});

const T = Date.parse("2026-11-27T21:35:07.412Z");
const SECOND = Math.floor(T / 1000) * 1000;

function open(settings: Partial<LogSettings> = {}, pid = 1000, freeBytes?: () => number) {
  const clock = fakeClock(T);
  /** What the Log said in *status after it opened. */
  const errors: string[] = [];
  /** What it printed before an upgrade that rebuilds the file. */
  const upgrading: string[] = [];
  const result = openLog(path, { ...DEFAULT_LOG_SETTINGS, ...settings }, {
    pid,
    clock,
    onError: (text) => errors.push(text),
    onUpgrade: (text) => upgrading.push(text),
    freeBytes,
  });
  if (result.log) opened.push(result.log);
  return { ...result, off: "off" in result ? result.off : undefined, log: result.log!, clock, errors, upgrading };
}

const line = (text: string, extra: Partial<LogLine> = {}): LogLine => ({
  kind: "message",
  nick: "alice",
  text,
  time: T,
  timeFromServer: true,
  ...extra,
});

const honk = { name: "#honk", kind: "channel" } as const;

/** The rows of the file, read with a second connection. */
function rows(sql = "SELECT kind, nick, text, msgid, ts FROM message ORDER BY ts, id") {
  const db = new Database(path, { readonly: true });
  try {
    return db.query(sql).all();
  } finally {
    db.close();
  }
}

/** Runs FTS5's own check of the index. Throws if the index is corrupt. */
function checkIndex() {
  const db = new Database(path);
  try {
    db.run("INSERT INTO message_fts (message_fts) VALUES ('integrity-check')");
  } finally {
    db.close();
  }
}

function search(word: string) {
  return rows(
    `SELECT m.text FROM message_fts JOIN message m ON m.id = message_fts.rowid
     WHERE message_fts MATCH '"${word}"'`,
  ).map((r) => (r as { text: string }).text);
}

const texts = () => rows().map((r) => (r as { text: string }).text);

test("the path follows XDG_DATA_HOME", () => {
  expect(defaultLogPath({ XDG_DATA_HOME: "/x" })).toBe("/x/honk/logs.db");
  expect(defaultLogPath({ HOME: "/h" })).toEndWith("/.local/share/honk/logs.db");
});

test("a new file is private and named once in *status", () => {
  const first = open();
  expect(first.notices).toEqual([`honk keeps a log of your chats in ${path}.`]);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(statSync(join(dir, "honk")).mode & 0o777).toBe(0o700);
  first.log.close();
  expect(open().notices).toEqual([]);
});

test("logs: enabled false keeps no file", () => {
  const result = open({ enabled: false });
  expect(result.log).toBeUndefined();
  expect(result.off).toBe("logs.enabled is false in the config");
  expect(() => statSync(path)).toThrow();
});

/** A Log file at schema version 6, before the rebuild of version 7, with one Line. */
function version6File() {
  mkdirSync(join(dir, "honk"), { recursive: true });
  const db = new Database(path, { create: true });
  prepare(db, 6);
  db.run("INSERT INTO network (id, config_id, display) VALUES (1, 'libera', 'Libera')");
  db.run("INSERT INTO buffer (id, network_id, name, display, kind) VALUES (1, 1, '#honk', '#honk', 'channel')");
  db.run(
    "INSERT INTO message (buffer_id, ts, ts_server, kind, nick, text, plain) VALUES (1, 1, 1, 'message', 'alice', 'hi', 'hi')",
  );
  db.close();
}

const versionOf = () => (rows("PRAGMA user_version")[0] as { user_version: number }).user_version;

test("the rebuild of version 7 waits for free disk, and says how much it needs", () => {
  version6File();
  const result = open({}, 1000, () => 1_000);
  expect(result.log).toBeUndefined();
  expect(result.notices).toHaveLength(1);
  expect(result.notices[0]).toMatch(/^honk keeps no log this time: upgrading it needs [\d.]+ MB free, and the disk has 0\.0 MB\.$/);
  expect(result.upgrading).toEqual([]);
  expect(versionOf()).toBe(6);
});

test("the rebuild of version 7 says it runs, once, and keeps the Lines", () => {
  version6File();
  expect(open().upgrading).toEqual([`honk: upgrading the log in ${path}, once. This can take a minute.`]);
  expect(versionOf()).toBe(SCHEMA_VERSION);
  expect(search("hi")).toEqual(["hi"]);
  opened.splice(0)[0]!.close();
  expect(open().upgrading).toEqual([]);
});

test("a new file is made at the current version, with no word of an upgrade", () => {
  expect(open().upgrading).toEqual([]);
  expect(versionOf()).toBe(SCHEMA_VERSION);
});

test("a file from a newer honk is left alone and logging turns off", () => {
  open().log.close();
  const db = new Database(path);
  db.run(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
  db.close();
  const again = open();
  expect(again.log).toBeUndefined();
  expect(again.notices[0]).toContain("from a newer honk");
  expect(again.off).toStartWith("the log is from a newer honk");
});

test("lines wait about a second, or until 100 lines, then go to the file in one write", () => {
  const { log, clock } = open();
  log.add("libera", honk, line("one"));
  expect(texts()).toEqual([]);
  clock.advance(1000);
  expect(texts()).toEqual(["one"]);
  for (let i = 0; i < 100; i++) log.add("libera", honk, line(`n${i}`, { time: T + i }));
  expect(texts()).toHaveLength(101);
});

test("the cache of Buffer ids stays small when thousands of people send DMs", () => {
  const { log } = open();
  for (let i = 0; i <= BUFFER_ID_CACHE; i++) log.add("libera", { name: `nick${i}`, kind: "dm" }, line(`hi ${i}`, { nick: `nick${i}` }));
  log.flush();
  expect((log as unknown as { bufferIds: Map<string, unknown> }).bufferIds.size).toBe(BUFFER_ID_CACHE);
  // A Buffer whose id left the cache still writes to its own row.
  log.add("libera", { name: "nick0", kind: "dm" }, line("again", { nick: "nick0" }));
  log.flush();
  expect(rows("SELECT b.name, m.text FROM message m JOIN buffer b ON b.id = m.buffer_id WHERE b.name = 'nick0' ORDER BY m.id")).toEqual([
    { name: "nick0", text: "hi 0" },
    { name: "nick0", text: "again" },
  ]);
});

test("close writes the lines still waiting", () => {
  const { log } = open();
  log.add("libera", honk, line("bye"));
  log.close();
  expect(texts()).toEqual(["bye"]);
});

test("lines wait while another program locks the file, and are written once it is free", () => {
  const { log, clock, errors } = open();
  const other = new Database(path);
  other.run("BEGIN IMMEDIATE");
  for (let i = 0; i < 150; i++) log.add("libera", honk, line(`n${i}`, { time: T + i }));
  expect(errors).toEqual([
    "could not write to the log: database is locked. honk keeps new lines and tries again.",
  ]);
  // Waiting for the next try, not trying again at each Line.
  clock.advance(4999);
  other.run("COMMIT");
  other.close();
  expect(texts()).toEqual([]);
  clock.advance(1);
  expect(texts()).toHaveLength(150);
  expect(errors.at(-1)).toBe("honk writes the log again.");
});

test("a REDACT waiting for its Line still marks it when the first write of the Line fails", () => {
  const { log, clock } = open();
  log.redact("libera", "m9", "alice", T + 5000);
  log.add("libera", honk, line("secret", { msgid: "m9", history: true }));
  const other = new Database(path);
  other.run("BEGIN IMMEDIATE");
  log.flush();
  other.run("COMMIT");
  other.close();
  clock.advance(5000);
  expect(rows("SELECT text, redacted_by FROM message")).toEqual([
    { text: "secret", redacted_by: "alice" },
  ]);
  expect(search("secret")).toEqual([]);
});

test("Lines dropped from a full queue stop the Sync marker, so the next start asks again", () => {
  const { log, errors } = open();
  log.setSyncMarker("libera", T - 60_000);
  log.flush();
  const other = new Database(path);
  other.run("BEGIN IMMEDIATE");
  for (let i = 0; i < 10_001; i++) log.add("libera", honk, line(`n${i}`, { time: T + i }));
  log.setSyncMarker("libera", T + 20_000);
  other.run("COMMIT");
  other.close();
  log.flush();
  expect(errors[1]).toStartWith("the log lost lines");
  expect(texts()).toHaveLength(9001);
  expect(log.syncMarker("libera")).toBe(T - 60_000);
});

test("a full queue keeps a channel rename, so the old Lines still move to the new name", () => {
  const { log } = open();
  log.add("libera", honk, line("before the rename"));
  log.flush();
  const other = new Database(path);
  other.run("BEGIN IMMEDIATE");
  log.renameBuffer("libera", "#honk", "#goose");
  for (let i = 0; i < 10_001; i++) log.add("libera", honk, line(`n${i}`, { time: T + i }));
  other.run("COMMIT");
  other.close();
  log.flush();
  expect(
    rows("SELECT b.name FROM message m JOIN buffer b ON b.id = m.buffer_id WHERE m.text = 'before the rename'"),
  ).toEqual([{ name: "#goose" }]);
});

test("Lines dropped from a full queue of a Network with no marker give it one from before them", () => {
  const { log } = open();
  log.add("libera", honk, line("written", { time: T - 60_000 }));
  log.flush();
  const other = new Database(path);
  other.run("BEGIN IMMEDIATE");
  // The oldest 1000 are dropped, n0 to n999. The newest Line written is then n10000.
  for (let i = 0; i < 10_001; i++) log.add("libera", honk, line(`n${i}`, { time: T + i }));
  other.run("COMMIT");
  other.close();
  log.flush();
  expect(texts()).toHaveLength(9002);
  expect(log.syncMarker("libera")).toBe(T - 1);
});

test("a line that can't be stored is left out, and the others of its write are kept", () => {
  const { log, errors } = open();
  log.add("libera", honk, line("before"));
  log.add("libera", honk, line("bad", { time: NaN }));
  log.add("libera", honk, line("after", { time: T + 1 }));
  log.flush();
  expect(texts()).toEqual(["before", "after"]);
  expect(errors).toEqual([
    "could not write a line to the log: NOT NULL constraint failed: message.ts",
  ]);
});

/** Writes junk over `pages` of `file` (1 is the first), as a broken disk can. */
function junkPages(file: string, pages: number[], pageSize = 4096) {
  const fd = openSync(file, "r+");
  try {
    for (const page of pages) {
      writeSync(fd, Buffer.alloc(pageSize, 0xa5), 0, pageSize, (page - 1) * pageSize);
    }
  } finally {
    closeSync(fd);
  }
}

/** Leaves a Log file that opens, but whose message table and indexes are junk. */
function damageMessagePages() {
  const first = open();
  for (let i = 0; i < 3000; i++) first.log.add("libera", honk, line(`old line ${i}`, { time: T + i }));
  first.log.close();
  const db = new Database(path, { readonly: true });
  const pageSize = (db.query("PRAGMA page_size").get() as { page_size: number }).page_size;
  const roots = db
    .query("SELECT rootpage FROM sqlite_schema WHERE tbl_name = 'message' AND rootpage > 1")
    .all() as { rootpage: number }[];
  db.close();
  junkPages(path, roots.map((r) => r.rootpage), pageSize);
}

const stoppedNotice = () =>
  `the log file ${path} is damaged, so honk stops writing to it until it restarts. ${DAMAGED_HELP}`;

test("a damaged file says once where it is and what to do, and the log stops writing", () => {
  damageMessagePages();
  const { log, clock, errors } = open();
  for (let i = 0; i < 300; i++) log.add("libera", honk, line(`new ${i}`, { time: T + 5000 + i }));
  log.flush();
  clock.advance(60_000);
  log.add("libera", honk, line("later", { time: T + 9000 }));
  log.flush();
  expect(errors).toEqual([stoppedNotice()]);
  expect(log.writable).toBe(false);
});

test("a file damaged at its start turns logging off with a notice that says what to do", () => {
  open().log.close();
  junkPages(path, [1]);
  const again = open();
  expect(again.log).toBeUndefined();
  expect(again.notices).toEqual([
    `honk keeps no log: the log file ${path} is damaged. ${DAMAGED_HELP}`,
  ]);
  expect(again.off).toBe(`the log file ${path} is damaged`);
});

test("a damaged lock file is named in the notice, not the log file", () => {
  open().log.close();
  junkPages(`${path}.lock`, [1]);
  expect(open().notices).toEqual([
    `honk keeps no log: the log file ${path}.lock is damaged. ${DAMAGED_HELP}`,
  ]);
});

test("after a damaged file stops one honk, a new file can be written by another", () => {
  damageMessagePages();
  const damaged = open({}, 1000);
  damaged.log.add("libera", honk, line("new"));
  damaged.log.flush();
  expect(damaged.log.writable).toBe(false);
  renameSync(path, `${path}.bad`);
  const next = open({}, 2000);
  expect(next.log.writable).toBe(true);
  next.log.add("libera", honk, line("fresh"));
  next.log.flush();
  expect(texts()).toEqual(["fresh"]);
});

test("damage found by the removal of old lines also stops writing, said once", () => {
  damageMessagePages();
  const { log, clock, errors } = open({ retentionDays: 1 });
  clock.advance(2 * 24 * 60 * 60 * 1000);
  expect(errors).toEqual([stoppedNotice()]);
  expect(log.writable).toBe(false);
});

test("close does not throw when the file is locked", () => {
  const { log } = open();
  log.add("libera", honk, line("lost"));
  const other = new Database(path);
  other.run("BEGIN IMMEDIATE");
  expect(() => log.close()).not.toThrow();
  other.run("ROLLBACK");
  other.close();
});

test("two identical lines in one second are both kept, and a Replay of them adds none", () => {
  const { log } = open();
  log.add("libera", honk, line("lol", { time: T }));
  log.add("libera", honk, line("lol", { time: T + 300 }));
  // soju's file store: whole seconds, no msgid.
  const batch = new HistoryBatch();
  log.add("libera", honk, line("lol", { time: SECOND, history: true }), batch);
  log.add("libera", honk, line("lol", { time: SECOND, history: true }), batch);
  log.flush();
  expect(texts()).toEqual(["lol", "lol"]);
  // A third copy in History is a real third line.
  const more = new HistoryBatch();
  for (let i = 0; i < 3; i++) {
    log.add("libera", honk, line("lol", { time: SECOND, history: true }), more);
  }
  log.flush();
  expect(texts()).toEqual(["lol", "lol", "lol"]);
  checkIndex();
});

test("the same msgid is stored once, live or in History", () => {
  const { log } = open();
  log.add("libera", honk, line("hi", { msgid: "AB12" }));
  log.add("libera", honk, line("hi", { msgid: "AB12" }));
  log.add("libera", honk, line("hi", { msgid: "AB12", history: true }));
  log.flush();
  expect(rows()).toHaveLength(1);
});

test("a Replay with a msgid gives it to the stored line without one", () => {
  const { log } = open();
  log.add("libera", honk, line("hi"));
  log.add("libera", honk, line("hi", { time: SECOND, msgid: "AB12", history: true }));
  log.flush();
  expect(rows()).toEqual([{ kind: "message", nick: "alice", text: "hi", msgid: "AB12", ts: T }]);
});

test("ZNC playback (time, no msgid) of lines stored with msgids adds nothing", () => {
  const { log } = open();
  log.add("libera", honk, line("one", { msgid: "m1" }));
  log.add("libera", honk, line("two", { msgid: "m2", time: T + 10 }));
  const batch = new HistoryBatch();
  log.add("libera", honk, line("one", { history: true }), batch);
  log.add("libera", honk, line("two", { time: T + 10, history: true }), batch);
  log.add("libera", honk, line("three", { time: T + 20, history: true }), batch);
  log.flush();
  expect(texts()).toEqual(["one", "two", "three"]);
});

test("a line timed by honk's clock matches History less than 2 seconds away", () => {
  const { log } = open();
  log.add("libera", honk, line("brb", { time: T + 1500, timeFromServer: false, self: true }));
  log.add("libera", honk, line("brb", { time: SECOND, history: true, msgid: "x" }));
  log.flush();
  expect(rows()).toEqual([{ kind: "message", nick: "alice", text: "brb", msgid: "x", ts: T + 1500 }]);
});

test("two kicks by one nick in one second are two Events: the kicked nick tells them apart", () => {
  const { log } = open();
  log.add("libera", honk, line("alice", { kind: "kick", subject: "dave" }));
  log.add("libera", honk, line("alice", { kind: "kick", subject: "erin", msgid: "k2", history: true }));
  log.flush();
  expect(rows("SELECT subject, msgid FROM message ORDER BY id")).toEqual([
    { subject: "dave", msgid: null },
    { subject: "erin", msgid: "k2" },
  ]);
});

test("formatting does not hide a Replay", () => {
  const { log } = open();
  log.add("libera", honk, line("\x02bold\x02"));
  log.add("libera", honk, line("bold", { history: true }));
  log.flush();
  expect(texts()).toEqual(["\x02bold\x02"]);
});

test("on an rfc1459 server, #a[b] and #A{B} are one Buffer", () => {
  const { log } = open();
  log.setNetwork("libera", { casemapping: "rfc1459" });
  log.add("libera", { name: "#a[b]", kind: "channel" }, line("one"));
  log.add("libera", { name: "#A{B}", kind: "channel" }, line("two", { time: T + 1 }));
  log.flush();
  expect(rows("SELECT name, display FROM buffer")).toEqual([{ name: "#a{b}", display: "#A{B}" }]);
});

test("each soju network behind one Server has its own Buffers", () => {
  const { log } = open();
  log.setNetwork("soju", { bouncerNetId: "1", display: "Libera.Chat" });
  log.add("soju", honk, line("on libera"));
  log.setNetwork("soju", { bouncerNetId: "2", display: "OFTC" });
  log.add("soju", honk, line("on oftc"));
  log.flush();
  expect(rows("SELECT config_id, bouncer_net, display FROM network ORDER BY id")).toEqual([
    { config_id: "soju", bouncer_net: "1", display: "Libera.Chat" },
    { config_id: "soju", bouncer_net: "2", display: "OFTC" },
  ]);
  expect(rows("SELECT count(*) AS n FROM buffer")).toEqual([{ n: 2 }]);
});

test("excluded Buffers are never logged, folded by the server's casemapping", () => {
  const { log } = open({ exclude: ["NickServ"] });
  log.setNetwork("libera", { exclude: ["#secret"] });
  log.add("libera", { name: "nickserv", kind: "dm" }, line("identify"));
  log.add("libera", { name: "#SECRET", kind: "channel" }, line("shh"));
  log.add("oftc", { name: "#secret", kind: "channel" }, line("not secret here"));
  log.flush();
  expect(texts()).toEqual(["not secret here"]);
});

test("a Line keeps its text without formatting only when it has formatting", () => {
  const { log } = open();
  log.add("libera", honk, line("plain words"));
  log.add("libera", honk, line("build \x0304failed\x03", { time: T + 1 }));
  log.flush();
  expect(rows("SELECT text, plain FROM message ORDER BY id")).toEqual([
    { text: "plain words", plain: null },
    { text: "build \x0304failed\x03", plain: "build failed" },
  ]);
  expect(search("words")).toEqual(["plain words"]);
  expect(search("failed")).toEqual(["build \x0304failed\x03"]);
  checkIndex();
});

test("search finds Chat lines without accents or formatting, and no Events", () => {
  const { log } = open();
  log.add("libera", honk, line("Café \x0304rouge"));
  log.add("libera", honk, line("rouge", { kind: "quit", time: T + 1 }));
  log.flush();
  expect(search("cafe")).toEqual(["Café \x0304rouge"]);
  expect(search("rouge")).toEqual(["Café \x0304rouge"]);
  checkIndex();
});

test("a redacted line stays, marked with who and when, and search no longer finds it", () => {
  const { log } = open({ retentionDays: 1 });
  log.add("libera", honk, line("oops secret", { msgid: "m1" }));
  log.redact("libera", "m1", "alice", T + 5000);
  log.redact("libera", "m1", "alice", T + 6000);
  log.flush();
  expect(rows("SELECT text, redacted_at, redacted_by FROM message")).toEqual([
    { text: "oops secret", redacted_at: T + 5000, redacted_by: "alice" },
  ]);
  expect(search("secret")).toEqual([]);
  checkIndex();
  // Retention deletes it later without a second index delete.
  expect(log.pruneBatch(T + 2 * 86_400_000)).toBe(1);
  checkIndex();
});

test("retention removes old Events after 30 days and keeps Chat lines", () => {
  const { log } = open();
  const old = T - 31 * 86_400_000;
  log.add("libera", honk, line("joined", { kind: "join", time: old }));
  log.add("libera", honk, line("ancient chat", { time: old }));
  log.add("libera", honk, line("recent join", { kind: "join", time: T - 1000 }));
  log.flush();
  expect(log.pruneBatch(T)).toBe(1);
  expect(texts()).toEqual(["ancient chat", "recent join"]);
  checkIndex();
});

test("retentionDays removes old Chat lines too", () => {
  const { log } = open({ retentionDays: 7 });
  log.add("libera", honk, line("old", { time: T - 8 * 86_400_000 }));
  log.add("libera", honk, line("new"));
  log.flush();
  expect(log.pruneBatch(T)).toBe(1);
  expect(texts()).toEqual(["new"]);
  checkIndex();
});

test("after a large prune, the free pages go back to the system in steps", () => {
  const { log, clock } = open({ retentionDays: 7 });
  for (let i = 0; i < 20_000; i++) {
    log.add("libera", honk, line(`old ${i} `.repeat(20), { time: T - 30 * 86_400_000 + i }));
  }
  log.flush();
  const freePages = () =>
    (rows("PRAGMA freelist_count")[0] as { freelist_count: number }).freelist_count;
  // The first prune waits a minute after the start, then each step 50 ms.
  clock.advance(60_000);
  const seen: number[] = [];
  for (let i = 0; i < 200; i++) {
    clock.advance(50);
    seen.push(freePages());
    if (seen.at(-1) === 0 && seen.some((n) => n > 0)) break;
  }
  // Up while old rows are deleted, then down a step at a time, not all at once.
  const peak = seen.indexOf(Math.max(...seen));
  expect(seen[peak]).toBeGreaterThan(1000);
  expect(seen.slice(peak + 1).some((n) => n > 0)).toBe(true);
  expect(freePages()).toBe(0);
  expect(texts()).toEqual([]);
});

test("a file without incremental vacuum does not try to free pages again and again", () => {
  open().log.close();
  const db = new Database(path);
  db.run("PRAGMA auto_vacuum = NONE");
  db.run("VACUUM");
  db.close();
  const { log, clock } = open({ retentionDays: 7 });
  for (let i = 0; i < 2000; i++) {
    log.add("libera", honk, line(`old ${i} `.repeat(20), { time: T - 30 * 86_400_000 + i }));
  }
  log.flush();
  const run = spyOn((log as unknown as { db: Database }).db, "run");
  clock.advance(60_000);
  for (let i = 0; i < 100; i++) clock.advance(50);
  expect(texts()).toEqual([]);
  expect(run.mock.calls.filter(([sql]) => String(sql).includes("incremental_vacuum"))).toEqual([]);
});

test("a second honk reads the file but does not write it", () => {
  const first = open({}, 1000);
  const second = open({}, 2000);
  expect(second.notices).toEqual([
    "Another honk (pid 1000) writes the log, so this one does not write to it.",
  ]);
  expect(second.log.writable).toBe(false);
  second.log.add("libera", honk, line("from the second"));
  second.log.flush();
  first.log.add("libera", honk, line("from the first"));
  first.log.flush();
  expect(texts()).toEqual(["from the first"]);
});

test("after a crash, the next honk writes, though another process has the old pid", () => {
  open({}, 1000).log.close();
  // The crashed honk left its row, and its lock went with it. pid 1 always runs.
  const db = new Database(path);
  db.run("INSERT INTO writer (id, pid, since) VALUES (1, 1, 0)");
  db.close();
  const next = open({}, 2000);
  expect(next.log.writable).toBe(true);
  expect(next.notices).toEqual([]);
});

test("the Sync marker is per Network and never moves back", () => {
  const { log } = open();
  expect(log.syncMarker("libera")).toBeUndefined();
  log.setSyncMarker("libera", T);
  log.setSyncMarker("libera", T - 5000);
  expect(log.syncMarker("libera")).toBe(T);
  log.setNetwork("libera", { bouncerNetId: "7" });
  expect(log.syncMarker("libera")).toBeUndefined();
});

test("a Network with Lines but no Sync marker has its newest server-time Line as the marker", () => {
  const { log } = open();
  // Another Network, newer: its Lines do not count for libera.
  log.setNetwork("libera", { bouncerNetId: "7" });
  log.add("libera", honk, line("on network 7", { time: T - 10_000 }));
  log.setNetwork("libera", { bouncerNetId: "" });
  log.add("libera", honk, line("old", { time: T - 60_000 }));
  log.add("libera", honk, line("newest", { time: T - 30_000 }));
  // honk's own clock says nothing about what the server had.
  log.add("libera", honk, line("no server time", { time: T, timeFromServer: false }));
  log.add("libera", { name: "dave", kind: "dm" }, line("in a DM", { time: T - 40_000 }));
  expect(log.syncMarker("libera")).toBe(T - 30_000);
  // It is written as the marker: a newer Line, such as History with a gap before it,
  // does not move it.
  log.add("libera", honk, line("after a gap", { time: T - 5_000 }));
  log.flush();
  expect(rows("SELECT synced_until FROM network WHERE bouncer_net = ''")).toEqual([
    { synced_until: T - 30_000 },
  ]);
  expect(log.syncMarker("libera")).toBe(T - 30_000);
});

test("a written Sync marker wins over the newest Line, even when it is older", () => {
  const { log } = open();
  log.add("libera", honk, line("newest", { time: T - 30_000 }));
  log.setSyncMarker("libera", T - 50_000);
  expect(log.syncMarker("libera")).toBe(T - 50_000);
});

test("a server time far ahead of honk's clock does not hold the Sync marker", () => {
  const { log } = open();
  const year2099 = Date.parse("2099-01-01T00:00:00Z");
  log.setSyncMarker("libera", year2099);
  expect(log.syncMarker("libera")).toBeUndefined();
  log.setSyncMarker("libera", T);
  expect(log.syncMarker("libera")).toBe(T);
});

test("a REDACT that comes before its Line marks the Line when it comes", () => {
  const { log } = open();
  log.redact("libera", "m9", "alice", T + 5000);
  log.add("libera", honk, line("too late", { msgid: "m9", history: true }));
  log.flush();
  expect(rows("SELECT text, redacted_by FROM message")).toEqual([
    { text: "too late", redacted_by: "alice" },
  ]);
  expect(search("late")).toEqual([]);
  checkIndex();
});

test("an existing folder for the Log becomes private too", () => {
  mkdirSync(join(dir, "honk"), { mode: 0o755 });
  chmodSync(join(dir, "honk"), 0o755);
  open();
  expect(statSync(join(dir, "honk")).mode & 0o777).toBe(0o700);
});

test("scrollback pages a Buffer's Lines newest first, by time and then row id", () => {
  const { log } = open();
  log.add("libera", honk, line("one", { time: T }));
  log.add("libera", honk, line("two", { time: T + 1000 }));
  log.add("libera", honk, line("three", { time: T + 1000 }));
  log.add("libera", { name: "#other", kind: "channel" }, line("elsewhere", { time: T + 1500 }));
  log.add("libera", honk, line("four", { time: T + 2000, msgid: "m4" }));
  log.redact("libera", "m4", "bob", T + 3000);
  const texts = (lines: { text: string }[]) => lines.map((l) => l.text);

  const newest = log.scrollback("libera", "#HONK", undefined, 2);
  expect(texts(newest)).toEqual(["three", "four"]);
  expect(newest[1]).toMatchObject({ msgid: "m4", redactedBy: "bob", timeFromServer: true });

  const older = log.scrollback("libera", "#honk", newest[0], 2);
  expect(texts(older)).toEqual(["one", "two"]);
  expect(log.scrollback("libera", "#honk", older[0], 2)).toEqual([]);
  expect(log.scrollback("libera", "#nowhere")).toEqual([]);
  expect(log.scrollback("efnet", "#honk")).toEqual([]);
});

const YEAR_2099 = Date.parse("2099-01-01T00:00:00Z");
/** The stored time of each Line, and the server time it keeps aside. */
const times = () => rows("SELECT text, msgid, ts, ts_server, server_ts FROM message ORDER BY ts, id");

/** A Line from a broken server clock, as Stream.receive gives it: honk's time, the server's aside. */
const ahead = (text: string, time: number, extra: Partial<LogLine> = {}) =>
  line(text, { time, timeFromServer: false, serverTime: YEAR_2099, ...extra });

test("a Line from a broken server clock keeps its server time aside, and retention removes it", () => {
  const { log } = open({ retentionDays: 7 });
  log.add("libera", honk, line("party time", { time: T - 1000 }));
  log.add("libera", honk, ahead("from 2099", T + 5000));
  log.add("libera", honk, line("newer real line", { time: T + 10_000 }));
  const lines = log.scrollback("libera", "#honk");
  expect(lines.map((l) => l.text)).toEqual(["party time", "from 2099", "newer real line"]);
  expect(lines[1]).toMatchObject({ time: T + 5000, timeFromServer: false, serverTime: YEAR_2099 });
  expect(log.pruneBatch(T + 30 * 86_400_000)).toBe(3);
  expect(texts()).toEqual([]);
});

test("a far-ahead time that did not come through Stream.receive is still stored as the time it came", () => {
  // The last guard: a row at 2099 would sort last forever and outlive retention.
  const { log, clock } = open();
  clock.advance(5000);
  log.add("libera", honk, line("from 2099", { time: YEAR_2099 }));
  log.flush();
  expect(times()).toEqual([{ text: "from 2099", msgid: null, ts: T + 5000, ts_server: 0, server_ts: YEAR_2099 }]);
});

test.each([
  ["no msgid, as ZNC", undefined, undefined],
  ["a msgid live and none in History, as soju's file store", "m2", undefined],
  ["the same msgid", "m2", "m2"],
])("a Line from a broken server clock and its Replay in History with %s are one Line", (_, liveMsgid, historyMsgid) => {
  const { log } = open();
  log.add("libera", honk, ahead("from 2099", T, { msgid: liveMsgid }));
  // History brings it a minute later, with honk's time then.
  log.add("libera", honk, ahead("from 2099", T + 60_000, { msgid: historyMsgid, history: true }), new HistoryBatch());
  log.flush();
  expect(times()).toEqual([
    { text: "from 2099", msgid: liveMsgid ?? null, ts: T, ts_server: 0, server_ts: YEAR_2099 },
  ]);
});

test("a History Line from a broken server clock with a msgid gives it to the same Line kept without one", () => {
  const { log } = open();
  log.add("libera", honk, ahead("from 2099", T));
  log.add("libera", honk, ahead("from 2099", T + 60_000, { msgid: "m2", history: true }), new HistoryBatch());
  log.flush();
  expect(times()).toEqual([{ text: "from 2099", msgid: "m2", ts: T, ts_server: 0, server_ts: YEAR_2099 }]);
});

test("your login to a services nick is kept with its password hidden, and search can't find the password", () => {
  const { log } = open();
  const nickserv = { name: "NickServ", kind: "dm" } as const;
  log.add("net", nickserv, line("IDENTIFY goose hunter2", { nick: "goose", self: true }));
  // NickServ's answer, and the same words from someone else, are kept as they are.
  log.add("net", nickserv, line("You are now identified for goose.", { nick: "NickServ" }));
  log.add("net", { name: "alice", kind: "dm" }, line("IDENTIFY goose hunter2", { nick: "goose", self: true }));
  log.flush();
  expect(texts()).toEqual(["IDENTIFY (hidden)", "You are now identified for goose.", "IDENTIFY goose hunter2"]);
  expect(search("hunter2")).toEqual(["IDENTIFY goose hunter2"]);
  checkIndex();
});

test("your login to a services nick from an earlier nick is hidden too, when History plays it back", () => {
  const { log } = open();
  // You were goose_ when you sent it, and are goose now: the Line is not "self".
  log.add("net", { name: "NickServ", kind: "dm" }, line("GHOST goose hunter2", { nick: "goose_", history: true }));
  log.flush();
  expect(texts()).toEqual(["GHOST (hidden)"]);
});

describe("with a LogScheduler", () => {
  let errors: string[] = [];
  function openScheduled() {
    errors = [];
    const scheduler = new LogScheduler({ checkpointEveryMs: 60_000 });
    const { log } = openLog(path, DEFAULT_LOG_SETTINGS, { pid: 1000, clock: fakeClock(T), scheduler, onError: (text) => errors.push(text) });
    opened.push(log!);
    return log!;
  }

  test("Lines wait for the scheduler's slice; a Log 1000 Lines behind writes at once", async () => {
    const log = openScheduled();
    for (let i = 0; i < 100; i++) log.add("libera", honk, line(`a${i}`, { time: T + i }));
    expect(rows()).toHaveLength(0);
    await new Promise((resolve) => setImmediate(resolve));
    expect(rows()).toHaveLength(100);
    // A History batch larger than MAX_QUEUE, in one turn: written as it comes, none lost.
    for (let i = 0; i < 12_000; i++) log.add("libera", honk, line(`b${i}`, { time: T + 1000 + i }));
    expect(rows()).toHaveLength(12_100);
    expect(errors).toEqual([]);
  });

  test("a checkpoint that a reader stops halves the count", () => {
    const log = openScheduled();
    for (let i = 0; i < 10; i++) log.add("libera", honk, line(`a${i}`, { time: T + i }));
    log.flush();
    // A reader's snapshot: the checkpoint can't copy what is written after it.
    const reader = new Database(path, { readonly: true });
    reader.run("BEGIN");
    reader.query("SELECT count(*) FROM message").get();
    for (let i = 0; i < 10; i++) log.add("libera", honk, line(`b${i}`, { time: T + 100 + i }));
    log.flush();
    const before = log.uncheckpointed;
    expect(before).toBeGreaterThan(0);
    log.checkpoint();
    expect(log.uncheckpointed).toBe(Math.floor(before / 2));
    reader.run("COMMIT");
    reader.close();
    log.checkpoint();
    expect(log.uncheckpointed).toBe(0);
  });
});

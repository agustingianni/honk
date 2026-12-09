/**
 * The tables of the Log (logs.db) and how a file is opened and upgraded. See ADR 0001
 * (docs/adr/0001-log-in-sqlite-with-fts5.md) and docs/research/message-log.md.
 *
 * The SQL uses nothing newer than SQLite 3.39, because on macOS Bun loads Apple's
 * SQLite, and macOS 13 ships about 3.39. So, for example, no FTS5
 * `contentless_delete` (3.43).
 */

import type { Database } from "bun:sqlite";
import { MAX_AHEAD_MS } from "../clock.ts";
import type { Casemapping } from "../irc/protocol/casemapping.ts";
import { hideYourPasswords, isServicesNick } from "../irc/protocol/redact.ts";
import { stripIrcFormatting } from "../notify.ts";
import { compareVersions } from "../version.ts";

/** The schema version this honk writes, kept in `PRAGMA user_version`. */
export const SCHEMA_VERSION = 9;

/** The oldest SQLite honk keeps a Log with. */
const MIN_SQLITE = "3.39.0";

/**
 * Chat lines: these kinds go in the full-text index. The other kinds are Events. A
 * change to either list, even to its order, needs a new schema version: see SCHEMA_V6.
 */
export const CHAT_KINDS = ["message", "action", "notice", "topic"] as const;
/** Events, which the Log keeps for `eventRetentionDays`. */
export const EVENT_KINDS = ["join", "part", "quit", "nick", "kick", "mode", "rename"] as const;

/** `kinds` as an SQL list: "'message', 'action'". */
export function sqlList(kinds: readonly string[]): string {
  return kinds.map((k) => `'${k}'`).join(", ");
}

const chatKindList = sqlList(CHAT_KINDS);

/** A Chat line, as the partial indexes of version 6 and every query on them write it. */
export const IS_CHAT = `kind IN (${chatKindList})`;
/** An Event, as the partial indexes of version 6 and every query on them write it. */
export const IS_EVENT = `kind IN (${sqlList(EVENT_KINDS)})`;

/**
 * Version 1. Times are Unix ms (UTC).
 *
 * The index holds exactly the Chat lines that are not redacted, and only the triggers
 * change it. A second FTS 'delete' of one row corrupts the index, so each trigger
 * checks the same condition:
 *
 *   insert a Chat line               -> added to the index
 *   redact it (redacted_at is set)   -> removed from the index
 *   delete it (retention)            -> removed, unless a redaction removed it already
 */
const SCHEMA_V1 = `
CREATE TABLE network (
  id             INTEGER PRIMARY KEY,
  config_id      TEXT NOT NULL,
  bouncer_net    TEXT NOT NULL DEFAULT '',
  display        TEXT NOT NULL,
  casemapping    TEXT NOT NULL DEFAULT 'rfc1459',
  synced_until   INTEGER,
  UNIQUE (config_id, bouncer_net)
);

CREATE TABLE buffer (
  id         INTEGER PRIMARY KEY,
  network_id INTEGER NOT NULL REFERENCES network(id),
  name       TEXT NOT NULL,
  display    TEXT NOT NULL,
  kind       TEXT NOT NULL,
  UNIQUE (network_id, name)
);

CREATE TABLE message (
  id          INTEGER PRIMARY KEY,
  buffer_id   INTEGER NOT NULL REFERENCES buffer(id),
  ts          INTEGER NOT NULL,
  ts_server   INTEGER NOT NULL,
  kind        TEXT NOT NULL,
  nick        TEXT NOT NULL DEFAULT '',
  subject     TEXT,
  text        TEXT NOT NULL,
  plain       TEXT NOT NULL,
  msgid       TEXT,
  self        INTEGER NOT NULL DEFAULT 0,
  mention     INTEGER NOT NULL DEFAULT 0,
  redacted_at INTEGER,
  redacted_by TEXT
);

CREATE INDEX message_buffer_ts ON message (buffer_id, ts);
CREATE INDEX message_buffer_nick_ts ON message (buffer_id, nick, ts);
CREATE INDEX message_kind_ts ON message (kind, ts);
CREATE UNIQUE INDEX message_buffer_msgid ON message (buffer_id, msgid)
  WHERE msgid IS NOT NULL;

CREATE VIRTUAL TABLE message_fts USING fts5 (
  plain,
  content = 'message', content_rowid = 'id',
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TRIGGER message_fts_ai AFTER INSERT ON message
WHEN new.redacted_at IS NULL AND new.kind IN (${chatKindList}) BEGIN
  INSERT INTO message_fts (rowid, plain) VALUES (new.id, new.plain);
END;

CREATE TRIGGER message_fts_redact AFTER UPDATE OF redacted_at ON message
WHEN old.redacted_at IS NULL AND new.redacted_at IS NOT NULL
  AND old.kind IN (${chatKindList}) BEGIN
  INSERT INTO message_fts (message_fts, rowid, plain) VALUES ('delete', old.id, old.plain);
END;

CREATE TRIGGER message_fts_ad AFTER DELETE ON message
WHEN old.redacted_at IS NULL AND old.kind IN (${chatKindList}) BEGIN
  INSERT INTO message_fts (message_fts, rowid, plain) VALUES ('delete', old.id, old.plain);
END;

CREATE TABLE writer (
  id    INTEGER PRIMARY KEY CHECK (id = 1),
  pid   INTEGER NOT NULL,
  since INTEGER NOT NULL
);
`;

/**
 * Version 2: a server time far ahead of honk's clock (a broken server clock) is stored
 * as honk's time in `ts`, so the Line neither sorts last forever nor outlives
 * retention. `server_ts` keeps the server's time, and the Replay rule matches by it
 * (#143). The upgrade does the same for the Lines a version 1 Log already holds, and
 * drops a Sync marker that such a time put in the future before #135: History could
 * never catch up past it, and without a marker honk starts that Network's sync over.
 */
const schemaV2 = (now: number) => `
ALTER TABLE message ADD COLUMN server_ts INTEGER;

CREATE INDEX message_buffer_server_ts ON message (buffer_id, server_ts)
  WHERE server_ts IS NOT NULL;

UPDATE message SET server_ts = ts, ts = ${now}, ts_server = 0 WHERE ts > ${now + MAX_AHEAD_MS};

UPDATE network SET synced_until = NULL WHERE synced_until > ${now + MAX_AHEAD_MS};
`;

/**
 * Version 3: the Network's 005 PREFIX and CHANMODES, so its mode lines read right
 * before the next 005 (#278). NULL until a server sends them: then the RFC defaults hold.
 */
const SCHEMA_V3 = `
ALTER TABLE network ADD COLUMN prefix TEXT;
ALTER TABLE network ADD COLUMN chanmodes TEXT;
`;

/**
 * Version 4: a Line's text can change, such as a password hidden after the fact, and
 * the index follows: the new text replaces the old one, unless the Line is out of the
 * index (an Event, or redacted).
 */
const SCHEMA_V4 = `
CREATE TRIGGER message_fts_au AFTER UPDATE OF plain ON message
WHEN old.redacted_at IS NULL AND new.redacted_at IS NULL AND old.kind IN (${chatKindList}) BEGIN
  INSERT INTO message_fts (message_fts, rowid, plain) VALUES ('delete', old.id, old.plain);
  INSERT INTO message_fts (rowid, plain) VALUES (new.id, new.plain);
END;
`;

/**
 * Also version 4: your Lines to NickServ and other services, kept before #161, get their
 * passwords hidden as Log.add hides them now ("IDENTIFY (hidden)"), with the same
 * hideYourPasswords. 'optimize' then rewrites the index without the old words.
 * secure_delete zeroes the pages and cells this frees. Free space from before this
 * upgrade, and old frames of the -wal file, may still hold a copy until SQLite reuses
 * them.
 */
function hideOldPasswords(db: Database): void {
  const dms = db
    .query(
      `SELECT b.id, b.name, n.casemapping FROM buffer b JOIN network n ON n.id = b.network_id
       WHERE b.kind = 'dm'`,
    )
    .all() as { id: number; name: string; casemapping: Casemapping }[];
  const lines = db.query("SELECT id, nick, text FROM message WHERE buffer_id = ?");
  const update = db.query("UPDATE message SET text = ?, plain = ? WHERE id = ?");
  const { secure_delete: before } = db.query("PRAGMA secure_delete").get() as { secure_delete: number };
  db.run("PRAGMA secure_delete = ON");
  let changed = false;
  for (const b of dms.filter((dm) => isServicesNick(dm.name))) {
    for (const r of lines.all(b.id) as { id: number; nick: string; text: string }[]) {
      const text = hideYourPasswords(b.name, r.nick, r.text, b.casemapping);
      if (text === r.text) continue;
      update.run(text, stripIrcFormatting(text), r.id);
      changed = true;
    }
  }
  if (changed) db.run("INSERT INTO message_fts (message_fts) VALUES ('optimize')");
  db.run(`PRAGMA secure_delete = ${before}`);
}

/**
 * Version 5: when the Network's backfill was done (see backfill.ts). NULL until then, so
 * a Network from before it gets one backfill too (#243).
 */
const SCHEMA_V5 = `
ALTER TABLE network ADD COLUMN backfilled_at INTEGER;
`;

/**
 * Version 6: smaller indexes. The (kind, ts) and (buffer_id, nick, ts) indexes held
 * every Line. Partial ones hold only what prune, search and the Replay check read:
 *
 *   message_event_ts        Events, for eventRetentionDays
 *   message_chat_ts         Chat lines, for retentionDays and search
 *   message_event_nick_ts   Events, for the Replay check (a Chat line reads its few
 *                           seconds through message_buffer_ts)
 *
 * Events are pruned after eventRetentionDays, so their indexes stay small.
 *
 * SQLite uses a partial index only for a query whose WHERE has the same term, so every
 * query writes IS_CHAT or IS_EVENT. A file keeps each index's WHERE as it was created:
 * after a change to CHAT_KINDS or EVENT_KINDS, the queries no longer match it, and
 * search and prune read the whole table until a new version creates the indexes again.
 * queryPlans.test.ts fails when a query reads all of message.
 */
const SCHEMA_V6 = `
DROP INDEX message_buffer_nick_ts;
DROP INDEX message_kind_ts;
CREATE INDEX message_event_ts ON message (ts) WHERE ${IS_EVENT};
CREATE INDEX message_chat_ts ON message (ts) WHERE ${IS_CHAT};
CREATE INDEX message_event_nick_ts ON message (buffer_id, nick, ts) WHERE ${IS_EVENT};
`;

/** A Line's text without formatting, from a message row such as `new`, `old` or `m`. */
export const plainOf = (row: string) => `coalesce(${row}.plain, ${row}.text)`;

/** Takes the `old` row's words out of the full-text index. */
const FTS_DELETE_OLD = `INSERT INTO message_fts (message_fts, rowid, plain) VALUES ('delete', old.id, ${plainOf("old")})`;

/**
 * Version 7: `plain` is NULL when it would be the same as `text`, which it is for
 * nearly every Line: only formatting codes, such as colors, make them differ.
 *
 *   "build \x0304failed\x03"   text, with "failed" in red     plain "build failed"
 *   "anyone around?"           text                           plain NULL
 *
 * The full-text index reads both through the view message_text. SQLite can't drop the
 * NOT NULL of a column, so the table is built again, with every row id kept. The index
 * no longer keeps each Line's word count (columnsize = 0): only ranking reads it, and
 * search sorts by time. On 1.26 million Lines with 30 days of Events: 289 MB -> 231 MB.
 *
 * message_fts_au follows a change to text or plain, and indexes coalesce(plain, text).
 * So a change to text must also set plain: NULL, or the text without formatting.
 */
const SCHEMA_V7 = `
CREATE TABLE message_new (
  id          INTEGER PRIMARY KEY,
  buffer_id   INTEGER NOT NULL REFERENCES buffer(id),
  ts          INTEGER NOT NULL,
  ts_server   INTEGER NOT NULL,
  kind        TEXT NOT NULL,
  nick        TEXT NOT NULL DEFAULT '',
  subject     TEXT,
  text        TEXT NOT NULL,
  plain       TEXT,
  msgid       TEXT,
  self        INTEGER NOT NULL DEFAULT 0,
  mention     INTEGER NOT NULL DEFAULT 0,
  redacted_at INTEGER,
  redacted_by TEXT,
  server_ts   INTEGER
);
INSERT INTO message_new
SELECT id, buffer_id, ts, ts_server, kind, nick, subject, text, nullif(plain, text), msgid,
       self, mention, redacted_at, redacted_by, server_ts
FROM message ORDER BY id;
DROP TABLE message_fts;
DROP TABLE message;
ALTER TABLE message_new RENAME TO message;

CREATE INDEX message_buffer_ts ON message (buffer_id, ts);
CREATE UNIQUE INDEX message_buffer_msgid ON message (buffer_id, msgid)
  WHERE msgid IS NOT NULL;
CREATE INDEX message_buffer_server_ts ON message (buffer_id, server_ts)
  WHERE server_ts IS NOT NULL;
CREATE INDEX message_event_ts ON message (ts) WHERE ${IS_EVENT};
CREATE INDEX message_chat_ts ON message (ts) WHERE ${IS_CHAT};
CREATE INDEX message_event_nick_ts ON message (buffer_id, nick, ts) WHERE ${IS_EVENT};

CREATE VIEW message_text AS SELECT id, ${plainOf("message")} AS plain FROM message;
CREATE VIRTUAL TABLE message_fts USING fts5 (
  plain,
  content = 'message_text', content_rowid = 'id', columnsize = 0,
  tokenize = 'unicode61 remove_diacritics 2'
);
INSERT INTO message_fts (rowid, plain)
SELECT id, ${plainOf("message")} FROM message WHERE redacted_at IS NULL AND ${IS_CHAT};

CREATE TRIGGER message_fts_ai AFTER INSERT ON message
WHEN new.redacted_at IS NULL AND new.${IS_CHAT} BEGIN
  INSERT INTO message_fts (rowid, plain) VALUES (new.id, ${plainOf("new")});
END;

CREATE TRIGGER message_fts_redact AFTER UPDATE OF redacted_at ON message
WHEN old.redacted_at IS NULL AND new.redacted_at IS NOT NULL AND old.${IS_CHAT} BEGIN
  ${FTS_DELETE_OLD};
END;

CREATE TRIGGER message_fts_ad AFTER DELETE ON message
WHEN old.redacted_at IS NULL AND old.${IS_CHAT} BEGIN
  ${FTS_DELETE_OLD};
END;

CREATE TRIGGER message_fts_au AFTER UPDATE OF text, plain ON message
WHEN old.redacted_at IS NULL AND new.redacted_at IS NULL AND old.${IS_CHAT} BEGIN
  ${FTS_DELETE_OLD};
  INSERT INTO message_fts (rowid, plain) VALUES (new.id, ${plainOf("new")});
END;
`;

/**
 * Version 8: how far you have read each Buffer, in ms, for a Server without
 * draft/read-marker (#706). With the cap, the server keeps the marker and honk writes
 * none here. NULL: no marker, so the Lines loaded from the Log count as read, as before.
 */
const SCHEMA_V8 = `
ALTER TABLE buffer ADD COLUMN read_at INTEGER;
`;

/**
 * Version 9: an index of the Mentions only, newest first, for the Mentions list (#707).
 * It is small: most Lines are no Mention. Rows from before version 9 keep their
 * `mention`, so a DM line from then is still 1; the list reads only channel rows.
 */
const SCHEMA_V9 = `
CREATE INDEX message_mention_ts ON message (ts) WHERE mention = 1;
`;

/** One function per version: MIGRATIONS[n] upgrades a file at version n to n + 1. */
const MIGRATIONS: ((db: Database) => void)[] = [
  (db) => db.run(SCHEMA_V1),
  (db) => db.run(schemaV2(Date.now())),
  (db) => db.run(SCHEMA_V3),
  (db) => {
    db.run(SCHEMA_V4);
    hideOldPasswords(db);
  },
  (db) => db.run(SCHEMA_V5),
  (db) => db.run(SCHEMA_V6),
  (db) => db.run(SCHEMA_V7),
  (db) => db.run(SCHEMA_V8),
  (db) => db.run(SCHEMA_V9),
];

/** The migrations that build the message table again: MIGRATIONS[6], to version 7. */
const REBUILDS = new Set([6]);

/**
 * True if upgrading a file from schema `from` to `to` builds the message table again,
 * which takes time and free disk. Not for a new file (version 0): its table is empty.
 */
export function rebuildsTable(from: number, to = SCHEMA_VERSION): boolean {
  if (from === 0) return false;
  for (let v = from; v < to; v++) if (REBUILDS.has(v)) return true;
  return false;
}

/**
 * Why this SQLite can't hold the Log, or undefined if it can: too old, or built
 * without FTS5.
 */
export function checkSqlite(db: Database): string | undefined {
  const { v } = db.query("SELECT sqlite_version() AS v").get() as { v: string };
  if (!(compareVersions(v, MIN_SQLITE) >= 0)) {
    return `SQLite ${v} is older than ${MIN_SQLITE}`;
  }
  // A file that holds the Log already has an FTS5 table, so FTS5 works.
  if (userVersion(db) > 0) return undefined;
  try {
    db.run("CREATE VIRTUAL TABLE temp.fts5_check USING fts5 (x)");
    db.run("DROP TABLE temp.fts5_check");
  } catch {
    return `SQLite ${v} has no FTS5`;
  }
  return undefined;
}

/** The file's schema version is newer than this honk knows. */
export class NewerSchemaError extends Error {
  constructor(version: number) {
    super(`is from a newer honk (schema ${version}, this honk knows ${SCHEMA_VERSION})`);
  }
}

/**
 * Sets the connection up and brings the schema to SCHEMA_VERSION, or to `target` (for a
 * test of an upgrade). Throws NewerSchemaError for a file from a newer honk, and leaves
 * it unchanged.
 */
export function prepare(db: Database, target = SCHEMA_VERSION): void {
  // For opening and upgrading. The Log waits less once it is open (see log.ts).
  db.run("PRAGMA busy_timeout = 5000");
  const version = userVersion(db);
  if (version > SCHEMA_VERSION) throw new NewerSchemaError(version);
  // Only before the first table: it changes how the file is laid out.
  if (version === 0) db.run("PRAGMA auto_vacuum = INCREMENTAL");
  db.run("PRAGMA journal_mode = WAL");
  // After a checkpoint, the -wal file shrinks back to this size (16 MB). Without it, it
  // stays as large as the largest write, such as a big prune.
  db.run(`PRAGMA journal_size_limit = ${16 * 1024 * 1024}`);
  db.run("PRAGMA synchronous = NORMAL");
  db.run("PRAGMA foreign_keys = ON");
  // IMMEDIATE takes the write lock before it reads the version: another honk that
  // upgraded the file while this one waited leaves less to do, or nothing.
  const upgrade = (to: number) =>
    db.transaction(() => {
      const now = userVersion(db);
      if (now > SCHEMA_VERSION) throw new NewerSchemaError(now);
      for (let v = now; v < to; v++) {
        MIGRATIONS[v]!(db);
        db.run(`PRAGMA user_version = ${v + 1}`);
      }
    }).immediate();
  // A new file takes every step in one transaction, so another honk never sees a version
  // in between (and says it upgrades the Log). A file with Lines commits each step on its own.
  if (version === 0) upgrade(target);
  else for (let v = version + 1; v <= target; v++) upgrade(v);
  // A rebuild leaves the old table's pages free inside the file.
  if (rebuildsTable(version, target)) db.run("PRAGMA incremental_vacuum");
}

/** The schema version of the open file: 0 for a new file. */
export function userVersion(db: Database): number {
  return (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
}

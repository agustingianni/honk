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
import { hidePasswords, isServicesNick } from "../irc/protocol/redact.ts";
import { stripIrcFormatting } from "../notify.ts";
import { compareVersions } from "../upgrade.ts";

/** The schema version this honk writes, kept in `PRAGMA user_version`. */
export const SCHEMA_VERSION = 4;

/** The oldest SQLite honk keeps a Log with. */
const MIN_SQLITE = "3.39.0";

/** Chat lines: these kinds go in the full-text index. The other kinds are Events. */
export const CHAT_KINDS = ["message", "action", "notice", "topic"] as const;
/** Events, which the Log keeps for `eventRetentionDays`. */
export const EVENT_KINDS = ["join", "part", "quit", "nick", "kick", "mode"] as const;

/** `kinds` as an SQL list: "'message', 'action'". */
export function sqlList(kinds: readonly string[]): string {
  return kinds.map((k) => `'${k}'`).join(", ");
}

const chatKindList = sqlList(CHAT_KINDS);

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
 * Version 4: your Lines to NickServ and other services, kept before #161, get their
 * passwords hidden as Log.add hides them now ("IDENTIFY (hidden)"), by the same rule: a
 * Line in a services DM that the service did not write. Each changed row leaves the
 * search index and comes back, and 'optimize' rewrites the index without the old words.
 * secure_delete zeroes the pages and cells this frees. Free space from before this
 * upgrade, and old frames of the -wal file, may still hold a copy until SQLite reuses
 * them.
 */
interface PasswordRow {
  id: number;
  kind: string;
  text: string;
  plain: string;
  redacted_at: number | null;
}

function hideOldPasswords(db: Database): void {
  const services = (db.query("SELECT id, name FROM buffer WHERE kind = 'dm'").all() as { id: number; name: string }[])
    .filter((b) => isServicesNick(b.name));
  const changed: PasswordRow[] = [];
  const lines = db.query(
    "SELECT id, kind, text, plain, redacted_at FROM message WHERE buffer_id = ? AND lower(nick) <> ?",
  );
  for (const b of services) {
    for (const r of lines.all(b.id, b.name) as PasswordRow[]) {
      const text = hidePasswords(b.name, r.text);
      if (text !== r.text) changed.push({ ...r, text });
    }
  }
  if (changed.length === 0) return;
  const { secure_delete: before } = db.query("PRAGMA secure_delete").get() as { secure_delete: number };
  db.run("PRAGMA secure_delete = ON");
  const indexed = new Set<string>(CHAT_KINDS);
  for (const r of changed) {
    const plain = stripIrcFormatting(r.text);
    // As the triggers decide: only a Chat line that is not redacted is in the index.
    const inIndex = r.redacted_at === null && indexed.has(r.kind);
    if (inIndex) db.run("INSERT INTO message_fts (message_fts, rowid, plain) VALUES ('delete', ?, ?)", [r.id, r.plain]);
    db.run("UPDATE message SET text = ?, plain = ? WHERE id = ?", [r.text, plain, r.id]);
    if (inIndex) db.run("INSERT INTO message_fts (rowid, plain) VALUES (?, ?)", [r.id, plain]);
  }
  db.run("INSERT INTO message_fts (message_fts) VALUES ('optimize')");
  db.run(`PRAGMA secure_delete = ${before}`);
}

/** One function per version: MIGRATIONS[n] upgrades a file at version n to n + 1. */
const MIGRATIONS: ((db: Database) => void)[] = [
  (db) => db.run(SCHEMA_V1),
  (db) => db.run(schemaV2(Date.now())),
  (db) => db.run(SCHEMA_V3),
  hideOldPasswords,
];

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
  for (let v = version; v < target; v++) {
    db.transaction(() => {
      MIGRATIONS[v]!(db);
      db.run(`PRAGMA user_version = ${v + 1}`);
    })();
  }
}

/** The schema version of the open file: 0 for a new file. */
export function userVersion(db: Database): number {
  return (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
}

/**
 * The Log: honk's own record of the Lines from every Network, in one SQLite file:
 *
 *   $XDG_DATA_HOME/honk/logs.db, or ~/.local/share/honk/logs.db
 *
 * IrcManager hands each Line to `add` as it comes. Lines wait in memory and go to the
 * file in one transaction about once a second, or at 100 Lines, and at `close`. If
 * another program locks the file or the disk is full, the Lines stay in memory (up to
 * 10,000) and honk tries again every 5 seconds. A damaged file does not get better:
 * honk says so once and stops writing to it for this run.
 *
 * Keys (ADR 0002): a Network is the Server `id` plus soju's BOUNCER_NETID ('' when there
 * is none). A Buffer is its name folded with the server's CASEMAPPING, so #Foo[ and
 * #foo{ are one Buffer on an rfc1459 server.
 *
 * Replays (ADR 0003) are decided by the same rule the screen uses, in replay.ts, with
 * the Lines already in the file as the kept Lines:
 *
 *   live:     @msgid=AB12;time=...07.412Z :alice PRIVMSG #honk :lol    -> stored
 *   History:  @time=...07.000Z :alice PRIVMSG #honk :lol               -> Replay, dropped
 *
 * Only one honk writes the file: the one that holds the lock on logs.db.lock. The
 * system lets the lock go when that honk ends, also in a crash. A second honk opens
 * the file, says which process writes it, and stores nothing: two writers would store
 * each Line without a msgid twice.
 */

import { Database } from "bun:sqlite";
import type { LogScheduler } from "./scheduler.ts";
import { chmodSync, closeSync, existsSync, openSync, statfsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { messageTime, systemClock, tooFarAhead, type Clock } from "../clock.ts";
import { stripIrcFormatting } from "../notify.ts";
import { type Casemapping, DEFAULT_CASEMAPPING, nameKey } from "../irc/names.ts";
import { hideYourPasswords } from "../irc/protocol/redact.ts";
import { checkReplay, type HistoryBatch, type ReplayLine } from "../irc/replay.ts";
import type { ModeSyntax } from "../types.ts";
import { makePrivateFolder } from "../writeFileAtomic.ts";
import {
  CHAT_KINDS,
  checkSqlite,
  EVENT_KINDS,
  IS_CHAT,
  IS_EVENT,
  NewerSchemaError,
  prepare,
  rebuildsTable,
  userVersion,
} from "./schema.ts";
import { MAX_BACKFILL_LINES } from "./backfill.ts";
import {
  CONTEXT_LINES,
  type LogContext,
  logContext,
  SEARCH_LIMIT,
  type SearchQuery,
  type SearchResult,
  searchLog,
} from "./search.ts";
import { SCROLLBACK_LINES } from "./scrollback.ts";
import { type LineCursor, linesBeside, modeSyntaxOf, type StoredLine } from "./storedLine.ts";

/** The `logs` settings in the config file. */
export interface LogSettings {
  /** False turns the Log off. */
  enabled: boolean;
  /** Days to keep Chat lines. 0 keeps them forever. */
  retentionDays: number;
  /** Days to keep Events (joins, parts, quits, nick changes, kicks). 0 keeps them forever. */
  eventRetentionDays: number;
  /** Buffer names never logged on any Server, such as "nickserv". */
  exclude: string[];
}

/** How many Buffer row ids the Log keeps in memory. */
export const BUFFER_ID_CACHE = 2000;

export const DEFAULT_LOG_SETTINGS: LogSettings = {
  enabled: true,
  retentionDays: 0,
  eventRetentionDays: 30,
  exclude: [],
};

type ChatKind = (typeof CHAT_KINDS)[number];
type EventKind = (typeof EVENT_KINDS)[number];

/** One Line for the Log. */
export interface LogLine {
  kind: ChatKind | EventKind;
  /** Who wrote it or did it. For a nick change, the old nick. */
  nick: string;
  /**
   * What it was done to: the new nick of a nick change, the nick a kick removed, the
   * old and new names of a channel rename ("#old #new"). Unset for other kinds.
   */
  subject?: string;
  /** As received, with formatting codes. The reason of a part, quit, kick or rename. */
  text: string;
  /** Unix ms. */
  time: number;
  /** True if `time` is the server's (a time tag), false if honk's clock. */
  timeFromServer: boolean;
  /**
   * The server's time, when it was too far ahead and `time` holds honk's instead, as
   * Stream.receive gives it (timeFromTag; see schema.ts, version 2).
   */
  serverTime?: number;
  msgid?: string;
  /** Your own Line, confirmed by the server. */
  self?: boolean;
  mention?: boolean;
  /** It came in History, so it may be a Replay. */
  history?: boolean;
}

/** The Buffer a Line goes in. The Log folds `name` with the Network's CASEMAPPING. */
export interface LogBuffer {
  /** As the server sent it, such as "#Honk" or "Alice". */
  name: string;
  kind: "channel" | "dm";
}

/** What the Log knows about the Network a Server reaches. */
export interface LogNetwork {
  /** soju's BOUNCER_NETID, or '' with no bouncer network. */
  bouncerNetId: string;
  /** The NETWORK name, or the Server's name. Shown, never a key. */
  display: string;
  casemapping: Casemapping;
  /**
   * The 005 PREFIX and CHANMODES. Unset: the Log keeps what it has, so a run that has
   * not seen a 005 yet never clears them.
   */
  modeSyntax?: ModeSyntax;
  /** Buffer names this Server never logs (the Server's `logExclude`). */
  exclude: string[];
}

/** Where the Log lives: `$XDG_DATA_HOME/honk/logs.db`, or `~/.local/share/honk/logs.db`. */
export function defaultLogPath(env: Record<string, string | undefined> = process.env): string {
  const base = env.XDG_DATA_HOME || join(homedir(), ".local", "share");
  return join(base, "honk", "logs.db");
}

/** How many Lines wait in memory before a write. */
const FLUSH_LINES = 100;
/**
 * The most Lines one write of a LogScheduler's slice takes. A large History batch comes
 * in one turn, and is written in several slices, with other work between them.
 */
const SLICE_LINES = 500;
/**
 * A Log with a LogScheduler this far behind writes at once. The scheduler gives all
 * Logs a few ms per turn of the event loop; when reading the sockets takes the rest,
 * as in a burst for many users, the Logs fall behind, and their queues grow with no
 * end. Writing at once makes the work that brings the Lines pay for them.
 */
const MAX_BEHIND_LINES = 1000;
const FLUSH_MS = 1000;
/** How long after a failed write the next try waits. */
const RETRY_MS = 5000;
/** The most Lines kept in memory while writes fail. The oldest go first. */
const MAX_QUEUE = 10_000;
/** How long a write waits for a file another program locks, on the UI thread. */
const WRITE_BUSY_MS = 250;
/**
 * Errors that come from one Line, such as a time that is not a number. Other errors,
 * such as a locked file or a full disk, may go away: the Lines wait for the next try.
 */
const ONE_LINE_ERROR = /^SQLITE_(CONSTRAINT|MISMATCH|TOOBIG|RANGE)/;

/** Errors of a damaged file. They don't go away, so trying again is no use. */
const DAMAGED_ERROR = /^SQLITE_(CORRUPT|NOTADB)/;

const sqliteCode = (err: unknown) => (err as { code?: string }).code ?? "";
const isOneLineError = (err: unknown) => ONE_LINE_ERROR.test(sqliteCode(err));
const isDamagedError = (err: unknown) => DAMAGED_ERROR.test(sqliteCode(err));

/**
 * What the user can do about a damaged file. An old -wal file next to a new log would be
 * read into it, so it goes too.
 */
export const DAMAGED_HELP =
  "Move it away, with its -wal and -shm files, and honk starts a new one at the next start.";
/** How many Lines one retention step deletes, so a long delete never stalls the screen. */
const PRUNE_BATCH = 500;
/**
 * How many redactions are kept for Lines the Log does not have yet. A REDACT can come
 * before its Line: its History batch writes its REDACTs first, and a later page can
 * hold the Line. The screen keeps as many (IrcManager.onRedact).
 */
export const MAX_EARLY_REDACTIONS = 500;
const PRUNE_PAUSE_MS = 50;
/**
 * How many free pages one step gives back to the system: about 20 ms. One
 * incremental_vacuum with no count frees them all at once, 0.9 s after a large prune.
 */
const VACUUM_PAGES = 1000;
/** The first retention run waits out the connect and join burst at startup. */
const FIRST_PRUNE_MS = 60_000;
/** How often old Lines are removed while honk runs. */
const PRUNE_EVERY_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** The farthest apart a kept Line and History can be and still match (see replay.ts). */
const MATCH_WINDOW_MS = 2000;

interface NetworkSnapshot extends LogNetwork {
  serverId: string;
  /** The `logs.exclude` and `logExclude` names, folded with `casemapping`. */
  excludeKeys: Set<string>;
}

type Op =
  | {
      type: "line";
      net: NetworkSnapshot;
      buffer: LogBuffer & { key: string };
      line: LogLine;
      batch?: HistoryBatch;
    }
  | { type: "redact"; net: NetworkSnapshot; msgid: string; by: string; time: number }
  | { type: "rename"; net: NetworkSnapshot; fromKey: string; toKey: string; toDisplay: string }
  | { type: "sync"; net: NetworkSnapshot; time: number }
  | { type: "backfilled"; net: NetworkSnapshot; time: number }
  | { type: "network"; net: NetworkSnapshot };

interface KeptRow {
  id: number;
  kind: string;
  nick: string;
  subject: string | null;
  text: string;
  ts: number;
  ts_server: number;
  server_ts: number | null;
  msgid: string | null;
}

/** A kept row as the Replay rule reads it. */
type KeptLine = ReplayLine & { id: number };

function keptLine(row: KeptRow): KeptLine {
  return {
    id: row.id,
    kind: row.kind,
    from: row.nick,
    subject: row.subject ?? undefined,
    text: row.text,
    timestamp: row.ts,
    timeFromServer: row.ts_server === 1,
    ...(row.server_ts !== null && { serverTime: row.server_ts }),
    msgid: row.msgid ?? undefined,
  };
}

/** Creates the file at `path` if it is missing, readable only by you. */
function createPrivate(path: string): void {
  if (!existsSync(path)) closeSync(openSync(path, "a", 0o600));
  chmodSync(path, 0o600);
}

/**
 * Takes the writer lock: an SQLite file in exclusive locking mode, which keeps its lock
 * while it is open. Undefined if another connection holds it. A pid in the Log is no
 * lock: after a crash and a restart, another process can have it.
 */
function takeWriterLock(path: string): Database | undefined {
  createPrivate(path);
  const lock = new Database(path);
  try {
    lock.run("PRAGMA busy_timeout = 0");
    lock.run("PRAGMA locking_mode = EXCLUSIVE");
    lock.run("BEGIN EXCLUSIVE");
    lock.run("COMMIT");
    return lock;
  } catch (err) {
    lock.close();
    if ((err as { code?: string }).code === "SQLITE_BUSY") return undefined;
    throw err;
  }
}

/** What `openLog` takes besides the path and the settings. Tests replace the defaults. */
interface OpenOptions {
  pid?: number;
  clock?: Clock;
  /** Called with a line for *status when a write fails. Once per kind of failure. */
  onError?: (text: string) => void;
  /** Called with a line to print before an upgrade that rebuilds the file. */
  onUpgrade?: (text: string) => void;
  /** The free bytes on the disk that holds folder `dir`. */
  freeBytes?: (dir: string) => number;
  /**
   * Shared by the Logs of one process that hosts many users: it runs their writes in
   * turn and does their checkpoints. See scheduler.ts. Without it, a Log writes on its
   * own timer and SQLite checkpoints by itself, which is right for one person.
   */
  scheduler?: LogScheduler;
  /** SQLite's page cache for this file, in KiB. SQLite's default is 2000. */
  cacheKiB?: number;
}

/** How much free disk a rebuild needs, for every byte of the file: a copy and its -wal. */
const REBUILD_SPACE = 2.5;

/** Infinity where the system can't tell: the check is a guard, the upgrade can still run. */
const freeBytesOf = (dir: string) => {
  try {
    const s = statfsSync(dir);
    return s.bavail * s.bsize;
  } catch {
    return Infinity;
  }
};

const fileBytes = (p: string) => (existsSync(p) ? statSync(p).size : 0);

/** In MB of 1024 x 1024 bytes, as honk's other sizes. */
const megabytes = (bytes: number) => (bytes / (1024 * 1024)).toFixed(1);

/**
 * Why the file at `path` can't be rebuilt now, or undefined if it can: a rebuild needs
 * free disk for a second copy while it runs. honk tries again at the next start.
 */
function rebuildSpaceError(path: string, freeBytes: (dir: string) => number): string | undefined {
  const need = Math.ceil((fileBytes(path) + fileBytes(`${path}-wal`)) * REBUILD_SPACE);
  const free = freeBytes(dirname(path));
  if (free >= need) return undefined;
  return `upgrading it needs ${megabytes(need)} MB free, and the disk has ${megabytes(free)} MB`;
}

/**
 * Opens the Log at `path`. Returns the Log, or none if honk keeps no Log, and the lines
 * to show in *status: where a new file is, why there is no Log, or that another honk
 * writes it. Without a Log, `off` says why, for search. honk works the same without a
 * Log.
 */
export function openLog(
  path: string,
  settings: LogSettings,
  options: OpenOptions = {},
): { log: Log; notices: string[] } | { log?: undefined; notices: string[]; off: string } {
  if (!settings.enabled) return { notices: [], off: "logs.enabled is false in the config" };
  const created = !existsSync(path);
  let db: Database | undefined;
  let lock: Database | undefined;
  /** The file being opened, for a notice that it is damaged. */
  let file = path;
  try {
    makePrivateFolder(dirname(path));
    // Also when the folder existed: mkdir sets the mode only on a new one.
    chmodSync(dirname(path), 0o700);
    // The file holds private messages. SQLite gives the -wal and -shm files the same mode.
    createPrivate(path);
    db = new Database(path, { create: true, strict: true });
    const unfit = checkSqlite(db);
    if (unfit) {
      db.close();
      return { notices: [`honk keeps no log: ${unfit}.`], off: unfit };
    }
    if (rebuildsTable(userVersion(db))) {
      const short = rebuildSpaceError(path, options.freeBytes ?? freeBytesOf);
      if (short) {
        db.close();
        return { notices: [`honk keeps no log this time: ${short}.`], off: short };
      }
      options.onUpgrade?.(`honk: upgrading the log in ${path}, once. This can take a minute.`);
    }
    prepare(db);
    file = `${path}.lock`;
    lock = takeWriterLock(file);
  } catch (err) {
    db?.close();
    return noLog(file, err);
  }
  let log: Log;
  try {
    log = new Log(db, settings, lock, options);
  } catch (err) {
    db.close();
    lock?.close();
    return noLog(path, err);
  }
  const notices: string[] = [];
  if (created) notices.push(`honk keeps a log of your chats in ${path}.`);
  if (!lock) {
    const pid = log.writerPid === undefined ? "" : ` (pid ${log.writerPid})`;
    notices.push(`Another honk${pid} writes the log, so this one does not write to it.`);
  }
  return { log, notices };
}

/** Why the file at `path` could not be opened: the *status line, and `off` for search. */
function noLog(path: string, err: unknown): { notices: string[]; off: string } {
  const message = (err as Error).message;
  if (isDamagedError(err)) {
    const off = `the log file ${path} is damaged`;
    return { notices: [`honk keeps no log: ${off}. ${DAMAGED_HELP}`], off };
  }
  // "<path> is from a newer honk (...)", or the error.
  if (err instanceof NewerSchemaError) {
    return { notices: [`honk keeps no log: ${path} ${message}.`], off: `the log ${message}` };
  }
  return { notices: [`honk keeps no log: ${message}.`], off: message };
}

/**
 * An open Log. `add` queues a Line; `flush` writes the queue in one transaction. See the
 * top of this file.
 */
export class Log {
  /** Without the lock: the pid of the honk that writes the file, once it wrote it. */
  readonly writerPid: number | undefined;
  private readonly clock: Clock;
  private readonly pid: number;
  private readonly onError: (text: string) => void;
  private readonly reportedErrors = new Set<string>();
  private queue: Op[] = [];
  private flushTimer: unknown;
  private readonly scheduler: LogScheduler | undefined;
  /** Lines written since the last checkpoint. See LogScheduler. */
  uncheckpointed = 0;
  /** The last write failed: the next one waits RETRY_MS, not for 100 Lines. */
  private failing = false;
  /**
   * Servers whose Lines were dropped from a full queue this run, with the time of the
   * oldest one. Their Sync markers no longer move, so the next start asks for the lost
   * History again. A Network with no marker gets one from just before it (pinLost).
   */
  private lostLines = new Map<string, number>();
  private pruneTimer: unknown;
  private closed = false;
  /**
   * The file frees pages with incremental_vacuum. A file made with tables before honk
   * set auto_vacuum (by an outside tool, say) can't, and keeps its free pages.
   */
  private readonly incrementalVacuum: boolean;
  private networks = new Map<string, NetworkSnapshot>();
  /** Row ids, cached. A snapshot is replaced whenever its Network changes. */
  private networkIds = new WeakMap<NetworkSnapshot, number>();
  /**
   * By network id and Buffer key: the row id and the display name it was written with.
   * Keeps the BUFFER_ID_CACHE used last, oldest first in Map order: a Core that runs for
   * months sees DMs from more nicks than it should keep, and a miss costs one upsert.
   */
  private bufferIds = new Map<string, { id: number; display: string }>();
  /** Redactions whose Line is not in the Log yet, by network id and msgid. */
  private earlyRedactions = new Map<string, { by: string; time: number }>();
  /** Keys of the early redactions the write in progress used: gone once it commits. */
  private usedRedactions: string[] = [];

  constructor(
    private readonly db: Database,
    private readonly settings: LogSettings,
    /**
     * The writer lock, or undefined if another honk holds it or this one gave it up. See
     * takeWriterLock.
     */
    private lock: Database | undefined,
    options: OpenOptions = {},
  ) {
    this.clock = options.clock ?? systemClock;
    this.pid = options.pid ?? process.pid;
    this.onError = options.onError ?? (() => {});
    this.scheduler = options.scheduler;
    if (options.cacheKiB !== undefined) {
      if (!Number.isInteger(options.cacheKiB) || options.cacheKiB < 0) throw new Error(`cacheKiB: not a whole number of KiB: ${options.cacheKiB}`);
      db.run(`PRAGMA cache_size = -${options.cacheKiB}`);
    }
    this.incrementalVacuum =
      (db.query("PRAGMA auto_vacuum").get() as { auto_vacuum: number }).auto_vacuum === 2;
    this.writerPid = this.takeWriter();
    // Opening waits longer (see prepare); a write waits for its next try instead.
    db.run(`PRAGMA busy_timeout = ${WRITE_BUSY_MS}`);
    if (this.writable) this.schedulePrune(FIRST_PRUNE_MS);
    if (this.scheduler && this.writable) {
      // The scheduler checkpoints, one Log at a time, outside of any commit.
      db.run("PRAGMA wal_autocheckpoint = 0");
      this.scheduler.add(this);
    }
  }

  /**
   * False while another honk writes the file, or once this one found it damaged: then
   * nothing is stored.
   */
  get writable(): boolean {
    return this.lock !== undefined && !this.closed;
  }

  /**
   * With the lock, writes this process in the writer row. Without it, returns the pid
   * the row names: the honk that holds the lock, once it wrote the row.
   */
  private takeWriter(): number | undefined {
    if (!this.lock) {
      const row = this.db.query("SELECT pid FROM writer WHERE id = 1").get() as
        | { pid: number }
        | null;
      return row?.pid;
    }
    this.db
      .query("INSERT OR REPLACE INTO writer (id, pid, since) VALUES (1, ?, ?)")
      .run(this.pid, this.clock.now());
    return undefined;
  }

  /** Updates what the Log knows about a Server's Network. Lines added later use it. */
  setNetwork(serverId: string, info: Partial<LogNetwork>): void {
    this.networks.set(serverId, this.snapshot(serverId, { ...this.networkOf(serverId), ...info }));
  }

  private networkOf(serverId: string): NetworkSnapshot {
    let net = this.networks.get(serverId);
    if (!net) {
      const fresh = { bouncerNetId: "", display: serverId, casemapping: DEFAULT_CASEMAPPING, exclude: [] };
      this.networks.set(serverId, (net = this.snapshot(serverId, fresh)));
    }
    return net;
  }

  /** A Network as Lines carry it, with its exclude names folded once. */
  private snapshot(serverId: string, net: LogNetwork): NetworkSnapshot {
    const names = [...this.settings.exclude, ...net.exclude];
    const excludeKeys = new Set(names.map((name) => nameKey(name, net.casemapping)));
    return { ...net, serverId, excludeKeys };
  }

  /**
   * Adds one Line to Buffer `buffer` of Server `serverId`. A Line from History gets its
   * Replay check when it is written; `batch` holds the counts of its History batch for
   * this Buffer (see HistoryBatch). A Line from a broken server clock comes with
   * honk's time and the server's in `serverTime` (timeFromTag), and both are stored.
   */
  add(serverId: string, buffer: LogBuffer, line: LogLine, batch?: HistoryBatch): void {
    if (!this.writable) return;
    const net = this.networkOf(serverId);
    const key = nameKey(buffer.name, net.casemapping);
    if (net.excludeKeys.has(key)) return;
    // Stream.receive has done this for every Line from the wire. A far-ahead time from
    // anywhere else would stay last and outlive retention, so the Log checks once more.
    const now = this.clock.now();
    if (line.serverTime === undefined && tooFarAhead(line.time, now)) {
      line = { ...line, time: now, timeFromServer: false, serverTime: line.time };
    }
    // Your login to NickServ never enters the file: "IDENTIFY (hidden)". Live, from
    // History, or an Echo, every Line comes through here.
    if (buffer.kind === "dm") {
      const text = hideYourPasswords(buffer.name, line.nick, line.text, net.casemapping);
      if (text !== line.text) line = { ...line, text };
    }
    this.push({ type: "line", net, buffer: { ...buffer, key }, line, batch });
  }

  /** Marks the Line with `msgid` on this Server as redacted by `by`. It stays in the Log. */
  redact(serverId: string, msgid: string, by: string, time: number): void {
    this.push({ type: "redact", net: this.networkOf(serverId), msgid, by, time });
  }

  /**
   * Moves a Buffer's Log rows to its new name (after a channel rename). If the new name
   * already has rows on this Network, merges the old ones into it.
   */
  renameBuffer(serverId: string, from: string, to: string): void {
    if (!this.writable) return;
    const net = this.networkOf(serverId);
    this.push({
      type: "rename",
      net,
      fromKey: nameKey(from, net.casemapping),
      toKey: nameKey(to, net.casemapping),
      toDisplay: to,
    });
  }

  /**
   * Writes what the Log knows of the Server's Network now, such as its mode syntax, even
   * if no Line comes to write it with. Call once the 005 lines are over: before them, a
   * bouncer's Network is not known yet (BOUNCER_NETID).
   */
  saveNetwork(serverId: string): void {
    this.push({ type: "network", net: this.networkOf(serverId) });
  }

  /**
   * Moves the Sync marker of the Server's Network to `time`: History up to then is in
   * the Log. It never moves back. A `time` too far ahead of honk's clock is ignored
   * (see MAX_AHEAD_MS). Written with the Lines added before it.
   */
  setSyncMarker(serverId: string, time: number): void {
    if (tooFarAhead(time, this.clock.now())) return;
    this.push({ type: "sync", net: this.networkOf(serverId), time });
  }

  /**
   * The Sync marker of the Server's Network, or undefined if the Log has nothing of it.
   * A Network with Lines but no marker yet (every run so far quit before the marker
   * first moved) gets the server time of its newest Line: each run asked the latest
   * History of every Buffer it joined, so the Log holds them up to then. It is written
   * as the marker at once, so the newer History this run logs, with maybe a gap before
   * it, never becomes the marker of a later start.
   */
  syncMarker(serverId: string): number | undefined {
    this.flushUnlessFailing();
    const net = this.networkOf(serverId);
    const row = this.db
      .query("SELECT id, synced_until AS t FROM network WHERE config_id = ? AND bouncer_net = ?")
      .get(serverId, net.bouncerNetId) as { id: number; t: number | null } | null;
    if (!row || row.t !== null) return row?.t ?? undefined;
    // The newest server-time Line of each Buffer, each found with message_buffer_ts.
    const newest = this.db
      .query(
        `SELECT max((SELECT m.ts FROM message m WHERE m.buffer_id = b.id AND m.ts_server = 1
                     ORDER BY m.ts DESC LIMIT 1)) AS t
         FROM buffer b WHERE b.network_id = ?`,
      )
      .get(row.id) as { t: number | null };
    if (newest.t === null) return undefined;
    this.setSyncMarker(serverId, newest.t);
    return newest.t;
  }

  /**
   * True once the backfill of the Server's Network is done (see backfill.ts), and while
   * this honk can't write the Log: then there is nothing to backfill into.
   */
  backfilled(serverId: string): boolean {
    if (!this.writable) return true;
    const net = this.networkOf(serverId);
    const result = this.read(
      () =>
        this.db
          .query("SELECT backfilled_at AS t FROM network WHERE config_id = ? AND bouncer_net = ?")
          .get(serverId, net.bouncerNetId) as { t: number | null } | null,
    );
    // A failed read: try again at the next start.
    return result === null ? false : "error" in result || result.t !== null;
  }

  /** The backfill of the Server's Network is done. Written with the Lines added before it. */
  setBackfilled(serverId: string, time: number): void {
    this.push({ type: "backfilled", net: this.networkOf(serverId), time });
  }

  /**
   * How many Chat lines the Log has of Buffer `name` on the Server's Network, counted up
   * to MAX_BACKFILL_LINES, and the time of its oldest Line of any kind. Events don't count: Retention removes them
   * sooner. A Buffer the Server excludes counts as full, since nothing of it would be
   * stored. Undefined when the Log can't tell: a failed read, or while writes fail, so
   * Lines added now may never land.
   */
  extent(serverId: string, name: string): { lines: number; oldest?: number } | undefined {
    const net = this.networkOf(serverId);
    const key = nameKey(name, net.casemapping);
    if (net.excludeKeys.has(key)) return { lines: Infinity };
    if (this.failing || this.lostLines.has(serverId)) return undefined;
    // One row, or none for a Buffer the Log has never seen. The count stops at
    // MAX_BACKFILL_LINES: the backfill only needs to know if it is reached.
    const result = this.read(
      () =>
        this.db
          .query(
            `SELECT (SELECT count(*) FROM (SELECT 1 FROM message
                       WHERE buffer_id = b.id AND ${IS_CHAT} LIMIT ?)) AS lines,
                    (SELECT min(ts) FROM message WHERE buffer_id = b.id) AS oldest
             FROM buffer b JOIN network n ON n.id = b.network_id
             WHERE n.config_id = ? AND n.bouncer_net = ? AND b.name = ?`,
          )
          .get(MAX_BACKFILL_LINES, serverId, net.bouncerNetId, key) as { lines: number; oldest: number | null } | null,
    );
    if (this.failing || (result !== null && "error" in result)) return undefined;
    if (result === null) return { lines: 0 };
    return { lines: result.lines, ...(result.oldest !== null && { oldest: result.oldest }) };
  }

  /** The time before which the Log keeps no Chat lines (see Retention), or undefined if it keeps them all. */
  keepsSince(): number | undefined {
    const days = this.settings.retentionDays;
    return days > 0 ? this.clock.now() - days * DAY_MS : undefined;
  }

  /**
   * The 005 PREFIX and CHANMODES the Server's Network last sent, or undefined if the Log
   * has none. Before a bouncer's 005 names its network (BOUNCER_NETID), the newest
   * Network of the Server that has them.
   */
  modeSyntax(serverId: string): ModeSyntax | undefined {
    const net = this.networkOf(serverId);
    const result = this.read(
      () =>
        this.db
          .query(
            `SELECT prefix, chanmodes FROM network WHERE config_id = ? AND prefix IS NOT NULL
             ORDER BY bouncer_net = ? DESC, id DESC LIMIT 1`,
          )
          .get(serverId, net.bouncerNetId) as { prefix: string | null; chanmodes: string | null } | null,
    );
    return result && !("error" in result) ? modeSyntaxOf(result) : undefined;
  }

  /**
   * The newest Chat lines that match `query` (see search.ts), with what waits in memory
   * written first. Works in a honk that only reads the file.
   */
  search(query: SearchQuery, limit = SEARCH_LIMIT): SearchResult | { error: string } {
    return this.read(() => searchLog(this.db, query, limit));
  }

  /**
   * How many Lines of its Buffer come after the Line with row id `id`, in the order a
   * Buffer shows them (time, then row id), counted up to `limit`: a hit from long ago in
   * a busy channel stops there. `limit` on a failed read, as if there were too many.
   * The `ts >=` bounds the index range, as in linesBeside.
   */
  linesAfter(id: number, limit: number): number {
    const result = this.read(() => {
      const row = this.db
        .query(
          `SELECT COUNT(*) AS n FROM (
             SELECT 1 FROM message h JOIN message m ON m.buffer_id = h.buffer_id
             WHERE h.id = ? AND m.ts >= h.ts AND (m.ts > h.ts OR m.id > h.id) LIMIT ?)`,
        )
        .get(id, limit) as { n: number };
      return row.n;
    });
    return typeof result === "number" ? result : limit;
  }

  /** The Lines around the Line with row id `id`, from a search hit. */
  context(id: number, around = CONTEXT_LINES): LogContext | undefined {
    const result = this.read(() => logContext(this.db, id, around));
    return result && !("error" in result) ? result : undefined;
  }

  /**
   * Up to `limit` Lines of Buffer `name` on the Server's Network, oldest first: the
   * newest ones, or the ones before `before`. Empty if the Log has none, or on a failed
   * read. See scrollback.ts.
   */
  scrollback(
    serverId: string,
    name: string,
    before?: LineCursor,
    limit = SCROLLBACK_LINES,
  ): StoredLine[] {
    const net = this.networkOf(serverId);
    const result = this.read(() => {
      const row = this.db
        .query(
          `SELECT b.id FROM buffer b JOIN network n ON n.id = b.network_id
           WHERE n.config_id = ? AND n.bouncer_net = ? AND b.name = ?`,
        )
        .get(serverId, net.bouncerNetId, nameKey(name, net.casemapping)) as { id: number } | null;
      return row ? linesBeside(this.db, row.id, "older", before, limit, { withRedacted: true }) : [];
    });
    return Array.isArray(result) ? result : [];
  }

  /**
   * Runs a read after a flush, or right away while writes fail: the next try is on its
   * timer. A failure (such as a busy file) comes back as an error.
   */
  private read<T>(run: () => T): T | { error: string } {
    if (this.closed) return { error: "the log is closed" };
    this.flushUnlessFailing();
    try {
      return run();
    } catch (err) {
      return { error: `could not read the log: ${(err as Error).message}` };
    }
  }

  private push(op: Op): void {
    if (!this.writable) return;
    this.queue.push(op);
    this.trimQueue();
    if (!this.failing && this.queue.length >= MAX_BEHIND_LINES) this.flush();
    else if (!this.failing && this.queue.length >= FLUSH_LINES) this.writeSoon();
    if (this.queue.length > 0) this.scheduleFlush();
  }

  /**
   * Writes what waits now, or with a scheduler in its next slice. While writes fail,
   * now: the scheduler is for the Logs that work.
   */
  private writeSoon(): void {
    if (this.scheduler && !this.failing) this.scheduler.request(this);
    else this.flush();
  }

  /** The scheduler's turn: writes up to SLICE_LINES, and asks again for the rest. */
  writeSome(): void {
    this.flush(SLICE_LINES);
    if (this.queue.length > 0 && !this.failing) this.scheduler?.request(this);
  }

  /** Writes what waits now, for a read that must see it. Not while writes fail. */
  private flushUnlessFailing(): void {
    if (!this.failing) this.flush();
  }

  /**
   * While writes fail, a full queue drops the oldest tenth of its Lines. The Sync markers
   * of the Servers those Lines came from stop for this run (see apply), so the next start
   * asks for that History again. A "network" or "rename" op stays: History can't bring
   * it back.
   */
  private trimQueue(): void {
    if (!this.failing || this.queue.length <= MAX_QUEUE) return;
    // Whole tenths, oldest first.
    let drop = Math.ceil((this.queue.length - MAX_QUEUE) / (MAX_QUEUE / 10)) * (MAX_QUEUE / 10);
    this.queue = this.queue.filter((op) => {
      if (drop === 0 || op.type === "network" || op.type === "rename" || op.type === "backfilled") return true;
      drop--;
      const time = op.type === "line" ? op.line.time : op.time;
      this.lostLines.set(op.net.serverId, Math.min(this.lostLines.get(op.net.serverId) ?? Infinity, time));
      return false;
    });
    this.report(
      "lost",
      `the log lost lines: honk keeps at most ${MAX_QUEUE.toLocaleString("en-US")} in memory while it can't write. A server that keeps History sends them again at the next start.`,
    );
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== undefined) return;
    // With a scheduler, each Log waits a little more or less, so the Logs of a shard
    // that got the same Line don't all ask in the same tick.
    const wait = this.failing ? RETRY_MS : this.scheduler ? this.scheduler.flushMs * (0.75 + Math.random() / 2) : FLUSH_MS;
    this.flushTimer = this.clock.setTimeout(() => {
      this.flushTimer = undefined;
      this.writeSoon();
    }, wait);
  }

  /**
   * Writes the waiting Lines, up to `max`, in one transaction. If the file is busy or
   * full, the Lines wait and honk tries again; a Line that can't be stored is left out.
   */
  flush(max = Infinity): void {
    if (this.flushTimer !== undefined) {
      this.clock.clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }
    if (this.queue.length === 0 || this.closed) return;
    const ops = this.queue.splice(0, max);
    const stopped = this.writeAll(ops);
    if (!stopped) {
      this.uncheckpointed += ops.length;
      return this.recovered();
    }
    if (isDamagedError(stopped.err)) return this.stopWriting();
    this.queue = ops.concat(this.queue);
    this.failing = true;
    this.trimQueue();
    this.scheduleFlush();
    this.report(
      "write",
      `could not write to the log: ${stopped.err.message}. honk keeps new lines and tries again.`,
    );
  }

  /**
   * Writes `ops` in one transaction. If one of them can't be stored, writes the others
   * without it, still in one transaction. Returns the error that stopped it, which may
   * go away: then nothing is written.
   */
  private writeAll(ops: Op[]): { err: Error } | undefined {
    try {
      this.write(ops);
      return undefined;
    } catch (err) {
      if (!isOneLineError(err)) return { err: err as Error };
    }
    const bad: Error[] = [];
    try {
      this.write(ops, (op) => {
        try {
          // A nested transaction is a savepoint: a bad op rolls back only itself.
          this.db.transaction(() => this.apply(op))();
        } catch (err) {
          if (!isOneLineError(err)) throw err;
          this.forgetIds();
          bad.push(err as Error);
        }
      });
    } catch (err) {
      return { err: err as Error };
    }
    if (bad.length > 0) {
      const what = bad.length === 1 ? "a line" : `${bad.length} lines`;
      this.onError(`could not write ${what} to the log: ${bad[0]!.message}`);
    }
    return undefined;
  }

  /** Applies `ops` in one transaction, each with `each`. On a failure nothing is written. */
  private write(ops: Op[], each = (op: Op) => this.apply(op)): void {
    this.usedRedactions = [];
    try {
      this.db.transaction(() => {
        this.pinLost(ops);
        for (const op of ops) each(op);
      })();
    } catch (err) {
      this.forgetIds();
      throw err;
    }
    for (const key of this.usedRedactions) this.earlyRedactions.delete(key);
  }

  /**
   * Gives a Network of `ops` that lost Lines and has no Sync marker one from just before
   * the oldest lost Line, in the write's transaction, so a write that fails tries again.
   * Without it, the next start would take the newest Line written after them as its
   * marker (see syncMarker).
   */
  private pinLost(ops: Op[]): void {
    if (this.lostLines.size === 0) return;
    const done = new Set<string>();
    for (const op of ops) {
      const since = this.lostLines.get(op.net.serverId);
      if (since === undefined || done.has(op.net.serverId)) continue;
      done.add(op.net.serverId);
      this.db
        .query("UPDATE network SET synced_until = ? WHERE id = ? AND synced_until IS NULL")
        .run(since - 1, this.networkId(op.net));
    }
  }

  /** The cached ids may name rows a rollback removed. */
  private forgetIds(): void {
    this.networkIds = new WeakMap();
    this.bufferIds.clear();
  }

  /** A write worked. After failed ones, says so, and the next failure is reported again. */
  private recovered(): void {
    if (!this.failing) return;
    this.failing = false;
    this.reportedErrors.delete("write");
    this.onError("honk writes the log again.");
  }

  /**
   * The file is damaged: drops what waits and writes nothing more this run. Gives up the
   * lock, so a honk started after the file was moved away can write a new one.
   */
  private stopWriting(): void {
    this.queue = [];
    this.failing = false;
    if (this.pruneTimer !== undefined) this.clock.clearTimeout(this.pruneTimer);
    this.giveUpWriter();
    this.report(
      "damaged",
      `the log file ${this.db.filename} is damaged, so honk stops writing to it until it restarts. ${DAMAGED_HELP}`,
    );
  }

  private report(kind: string, text: string): void {
    if (this.reportedErrors.has(kind)) return;
    this.reportedErrors.add(kind);
    this.onError(text);
  }

  private apply(op: Op): void {
    const networkId = this.networkId(op.net);
    if (op.type === "sync") {
      // Lines of this Server were lost: the marker must stay before them.
      if (this.lostLines.has(op.net.serverId)) return;
      this.db
        .query(
          "UPDATE network SET synced_until = max(coalesce(synced_until, 0), ?) WHERE id = ?",
        )
        .run(op.time, networkId);
    } else if (op.type === "backfilled") {
      // Lines of this Server were lost: the next start pages for them again.
      if (this.lostLines.has(op.net.serverId)) return;
      this.db.query("UPDATE network SET backfilled_at = ? WHERE id = ?").run(op.time, networkId);
    } else if (op.type === "redact") {
      this.applyRedact(networkId, op.msgid, op.by, op.time);
    } else if (op.type === "rename") {
      this.applyRename(networkId, op.fromKey, op.toKey, op.toDisplay);
    } else if (op.type === "line") {
      // A "network" op needs no more: networkId above wrote the row.
      this.applyLine(networkId, this.bufferId(networkId, op.buffer), op.line, op.batch);
    }
  }

  /** The row id of the Network, written or updated when the snapshot is new. */
  private networkId(net: NetworkSnapshot): number {
    const cached = this.networkIds.get(net);
    if (cached !== undefined) return cached;
    const { id } = this.db
      .query(
        `INSERT INTO network (config_id, bouncer_net, display, casemapping, prefix, chanmodes)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (config_id, bouncer_net)
         DO UPDATE SET display = excluded.display, casemapping = excluded.casemapping,
           prefix = coalesce(excluded.prefix, prefix), chanmodes = coalesce(excluded.chanmodes, chanmodes)
         RETURNING id`,
      )
      .get(
        net.serverId,
        net.bouncerNetId,
        net.display,
        net.casemapping,
        net.modeSyntax?.prefix ?? null,
        net.modeSyntax?.chanmodes ?? null,
      ) as { id: number };
    this.networkIds.set(net, id);
    return id;
  }

  /** The row id of the Buffer, written again when its display name changed. */
  private bufferId(networkId: number, buffer: LogBuffer & { key: string }): number {
    const cacheKey = `${networkId}\0${buffer.key}`;
    let entry = this.bufferIds.get(cacheKey);
    // Set again below, so the key moves to the end of the Map's order.
    this.bufferIds.delete(cacheKey);
    if (entry?.display !== buffer.name) {
      const { id } = this.db
        .query(
          `INSERT INTO buffer (network_id, name, display, kind) VALUES (?, ?, ?, ?)
           ON CONFLICT (network_id, name) DO UPDATE SET display = excluded.display
           RETURNING id`,
        )
        .get(networkId, buffer.key, buffer.name, buffer.kind) as { id: number };
      entry = { id, display: buffer.name };
    }
    this.bufferIds.set(cacheKey, entry);
    if (this.bufferIds.size > BUFFER_ID_CACHE) this.bufferIds.delete(this.bufferIds.keys().next().value!);
    return entry.id;
  }

  /**
   * The kept Lines that could match `line`: the same msgid, or the same nick near its
   * time. Near the server's time on both sides when it was far ahead (see schema.ts).
   */
  private keptNear(bufferId: number, line: LogLine): KeptLine[] {
    const cols = "id, kind, nick, subject, text, ts, ts_server, server_ts, msgid";
    const time = line.serverTime ?? line.time;
    // Only a Line of the same kind matches. An Event reads the nick's Events through
    // message_event_nick_ts: History after a netsplit can bring thousands of joins in one
    // second, and reading all of them for each one took 575 ms for 3000 joins instead of
    // 4. A Chat line reads every Line of those seconds through (buffer_id, ts): a few,
    // or about 0.5 ms each in the middle of such a burst. An index for that would be as
    // large as the one version 6 dropped.
    const kinds = (EVENT_KINDS as readonly string[]).includes(line.kind) ? `AND ${IS_EVENT}` : "";
    // Two queries joined with UNION, so each one uses its own index; the second one
    // (buffer_id, server_ts). One WHERE with an OR would read every row of the Buffer.
    const rows = this.db
      .query(
        `SELECT ${cols} FROM message WHERE buffer_id = ?1 AND nick = ?2 AND ts BETWEEN ?3 AND ?4 ${kinds}
         UNION
         SELECT ${cols} FROM message WHERE buffer_id = ?1 AND server_ts BETWEEN ?3 AND ?4 AND nick = ?2 ${kinds}
         ORDER BY ts, id`,
      )
      .all(bufferId, line.nick, time - MATCH_WINDOW_MS, time + MATCH_WINDOW_MS) as KeptRow[];
    if (line.msgid && !rows.some((r) => r.msgid === line.msgid)) {
      const same = this.db
        .query(`SELECT ${cols} FROM message WHERE buffer_id = ? AND msgid = ?`)
        .get(bufferId, line.msgid) as KeptRow | null;
      if (same) rows.push(same);
    }
    return rows.map(keptLine);
  }

  private applyLine(networkId: number, bufferId: number, line: LogLine, batch?: HistoryBatch): void {
    if (line.history) {
      const verdict = checkReplay(
        this.keptNear(bufferId, line),
        {
          kind: line.kind,
          from: line.nick,
          subject: line.subject,
          text: line.text,
          ...messageTime(line),
          msgid: line.msgid,
          isHistory: true,
        },
        batch,
      );
      if (verdict.type === "replay") return;
      if (verdict.type === "give-msgid") {
        this.db.query("UPDATE message SET msgid = ? WHERE id = ?").run(verdict.msgid, verdict.line.id);
        return;
      }
    }
    // A REDACT that came before this Line.
    const early = line.msgid ? this.takeEarlyRedaction(networkId, line.msgid) : undefined;
    // NULL unless formatting makes it differ from the text (see schema.ts, version 7).
    const plain = stripIrcFormatting(line.text);
    // A live Line with a msgid the Log has is dropped by the unique index.
    this.db
      .query(
        `INSERT INTO message
           (buffer_id, ts, ts_server, server_ts, kind, nick, subject, text, plain, msgid, self,
            mention, redacted_at, redacted_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT DO NOTHING`,
      )
      .run(
        bufferId,
        line.time,
        line.timeFromServer ? 1 : 0,
        line.serverTime ?? null,
        line.kind,
        line.nick,
        line.subject ?? null,
        line.text,
        plain === line.text ? null : plain,
        line.msgid ?? null,
        line.self ? 1 : 0,
        line.mention ? 1 : 0,
        early?.time ?? null,
        early?.by ?? null,
      );
  }

  /** A redaction that waits for this Line. It is removed once the write commits. */
  private takeEarlyRedaction(networkId: number, msgid: string) {
    const key = `${networkId}\0${msgid}`;
    const early = this.earlyRedactions.get(key);
    if (early) this.usedRedactions.push(key);
    return early;
  }

  /**
   * Marks the Line with `msgid` redacted. A trigger takes its text out of the index, so
   * search no longer finds it. If the Log does not have the Line yet, the redaction
   * waits for it.
   */
  private applyRedact(networkId: number, msgid: string, by: string, time: number): void {
    const { changes } = this.db
      .query(
        `UPDATE message SET redacted_at = ?, redacted_by = ?
         WHERE msgid = ? AND redacted_at IS NULL
           AND buffer_id IN (SELECT id FROM buffer WHERE network_id = ?)`,
      )
      .run(time, by, msgid, networkId);
    if (changes > 0) return;
    // Already redacted, or not in the Log yet.
    const known = this.db
      .query(
        `SELECT 1 FROM message WHERE msgid = ?
           AND buffer_id IN (SELECT id FROM buffer WHERE network_id = ?)`,
      )
      .get(msgid, networkId);
    if (known) return;
    this.earlyRedactions.set(`${networkId}\0${msgid}`, { by, time });
    if (this.earlyRedactions.size > MAX_EARLY_REDACTIONS) {
      this.earlyRedactions.delete(this.earlyRedactions.keys().next().value!);
    }
  }

  /** Moves a Buffer's rows to `toKey`/`toDisplay`, merging if `toKey` already exists. */
  private applyRename(networkId: number, fromKey: string, toKey: string, toDisplay: string): void {
    const oldRow = this.db
      .query("SELECT id FROM buffer WHERE network_id = ? AND name = ?")
      .get(networkId, fromKey) as { id: number } | null;
    if (!oldRow) return;
    if (fromKey !== toKey) {
      this.bufferIds.delete(`${networkId}\0${fromKey}`);
      // The row takes the new name if no other row has it: then no Line has to move.
      this.db.query("UPDATE OR IGNORE buffer SET name = ? WHERE id = ?").run(toKey, oldRow.id);
    }
    // Writes the new display name, and caches the row.
    const into = this.bufferId(networkId, { key: toKey, name: toDisplay, kind: "channel" });
    if (into === oldRow.id) return;
    // The new name had its own rows: the old Lines join them. A Line both have stays once.
    this.db.query("UPDATE OR IGNORE message SET buffer_id = ? WHERE buffer_id = ?").run(into, oldRow.id);
    this.db.query("DELETE FROM message WHERE buffer_id = ?").run(oldRow.id);
    this.db.query("DELETE FROM buffer WHERE id = ?").run(oldRow.id);
  }

  private schedulePrune(ms: number): void {
    this.pruneTimer = this.clock.setTimeout(() => this.pruneStep(), ms);
  }

  /**
   * Deletes one batch of old rows, or once none is left, frees one batch of the pages
   * they used. Then schedules the next step.
   */
  private pruneStep(): void {
    if (!this.writable) return;
    let more = false;
    try {
      const deleted = this.pruneBatch(this.clock.now());
      // The deletes wait in the -wal file too, until a checkpoint.
      this.uncheckpointed += deleted;
      more = deleted > 0 || this.vacuumBatch();
    } catch (err) {
      if (isDamagedError(err)) return this.stopWriting();
      this.report("prune", `could not remove old lines from the log: ${(err as Error).message}`);
    }
    this.schedulePrune(more ? PRUNE_PAUSE_MS : PRUNE_EVERY_MS);
  }

  /** Gives up to VACUUM_PAGES free pages back to the system. True if more are left. */
  private vacuumBatch(): boolean {
    if (!this.incrementalVacuum) return false;
    const free = () => (this.db.query("PRAGMA freelist_count").get() as { freelist_count: number }).freelist_count;
    const before = free();
    if (before === 0) return false;
    this.db.run(`PRAGMA incremental_vacuum(${VACUUM_PAGES})`);
    const after = free();
    // The freed pages wait in the -wal file too, until a checkpoint.
    this.uncheckpointed += before - after;
    return after > 0;
  }

  /** Deletes up to PRUNE_BATCH rows older than their retention. Returns how many. */
  pruneBatch(now: number): number {
    let deleted = 0;
    const rules: [string, number][] = [
      [IS_EVENT, this.settings.eventRetentionDays],
      [IS_CHAT, this.settings.retentionDays],
    ];
    for (const [kind, days] of rules) {
      if (days <= 0 || deleted >= PRUNE_BATCH) continue;
      deleted += this.db
        .query(
          `DELETE FROM message WHERE id IN (
             SELECT id FROM message WHERE ${kind} AND ts < ? LIMIT ?)`,
        )
        .run(now - days * DAY_MS, PRUNE_BATCH - deleted).changes;
    }
    return deleted;
  }

  /**
   * Moves what the -wal file holds into the database file, without waiting for readers.
   * A reader (`honk log`, a second honk) can stop it part way: then the count only
   * halves, so the scheduler tries again later, and the other Logs get their turns.
   */
  checkpoint(): void {
    if (!this.writable) return;
    try {
      const r = this.db.query("PRAGMA wal_checkpoint(PASSIVE)").get() as { busy: number; log: number; checkpointed: number };
      this.uncheckpointed = r.busy === 0 && r.checkpointed === r.log ? 0 : Math.floor(this.uncheckpointed / 2);
    } catch {
      // A busy or failing file: the next turn tries again, and a write reports errors.
    }
  }

  /**
   * Writes what waits, gives up the writer row, and closes the file. Never throws: it
   * runs as honk exits, when a busy or missing file can only lose what waits.
   */
  close(): void {
    if (this.closed) return;
    this.scheduler?.remove(this);
    this.flush();
    if (this.flushTimer !== undefined) this.clock.clearTimeout(this.flushTimer);
    if (this.pruneTimer !== undefined) this.clock.clearTimeout(this.pruneTimer);
    this.giveUpWriter();
    this.closed = true;
    this.db.close();
  }

  /** Gives up the writer row and the lock: another honk may write now. Never throws. */
  private giveUpWriter(): void {
    if (!this.lock) return;
    try {
      this.db.query("DELETE FROM writer WHERE pid = ?").run(this.pid);
    } catch {
      // The next honk takes over the row of a process that is gone.
    }
    this.lock.close();
    this.lock = undefined;
  }
}

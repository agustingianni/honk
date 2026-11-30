/**
 * The backfill: once per Network, honk copies all the History the server keeps into the
 * Log, up to MAX_BACKFILL_LINES per Buffer (#243). Without it, the first start logs only
 * the latest 50 Lines of each channel it joins, and no DM that is not open.
 *
 *   CHATHISTORY TARGETS timestamp=2000-01-01T00:00:00.000Z timestamp=<now + 1 h> 100
 *     -> #honk, dave, ...   (more pages while a page is full)
 *   then one target at a time, from the oldest Line the Log has of it:
 *   CHATHISTORY BEFORE #honk timestamp=<oldest + PAGE_OVERLAP_MS> 100
 *   CHATHISTORY BEFORE #honk timestamp=<oldest of that page + PAGE_OVERLAP_MS> 100
 *   ... until a page is empty, or the Log holds MAX_BACKFILL_LINES of #honk
 *   a target with nothing in the Log starts with CHATHISTORY LATEST dave * 100
 *
 * The pages go to the Log only: no Buffer opens, nothing shows on screen, no read
 * marker moves. The Replay check drops what the Log has. Old Lines show up through log
 * search, or in a Buffer's scrollback.
 *
 * It starts START_AFTER_MS after the connection is ready, so the joins and their
 * History go first, and every request goes on the background lane. Once every target
 * is done, the Log keeps that the Network is backfilled (network.backfilled_at), and it
 * never runs again: the Sync marker's fills take over (see logSync.ts). A quit in the
 * middle leaves it unset, so the next start goes on paging back from the oldest Line
 * of each target.
 */

import { MAX_AHEAD_MS, systemClock, type Clock } from "../clock.ts";
import { PAGE_OVERLAP_MS, SETTLE_MS } from "./logSync.ts";

/** The most Lines the backfill brings a Buffer to. */
export const MAX_BACKFILL_LINES = 10_000;
/** Lines asked for in each page. The server's page cap may lower it. */
export const BACKFILL_PAGE = 100;
/** TARGETS asks for History since then: before any server kept it. */
export const BACKFILL_SINCE = Date.parse("2000-01-01T00:00:00.000Z");
/** How long after the connection is ready the backfill starts: the joins come first. */
export const START_AFTER_MS = SETTLE_MS;

/** One page the backfill asks for: BEFORE `before`, or LATEST * when unset. */
export interface BackfillPage {
  target: string;
  before?: number;
  limit: number;
}

/** What a page held: the server times of its Lines, and how many lines in all. */
export interface BackfillResult {
  times: number[];
  lines: number;
  /** honk cut the batch short: a short page does not mean the end. */
  incomplete?: boolean;
}

/** What the backfill reads from and writes to the Log. */
export interface BackfillLog {
  /** True once the Network's backfill is done, or when the Log can't be written. */
  backfilled(serverId: string): boolean;
  setBackfilled(serverId: string, time: number): void;
  /** How many Lines the Log has of Buffer `name`, and the time of its oldest. */
  extent(serverId: string, name: string): { lines: number; oldest?: number };
}

/** What the backfill sends, through IrcManager. */
export interface BackfillHost {
  /** Sends CHATHISTORY TARGETS for `from` to `to`. Returns the limit it sent. */
  askTargets(serverId: string, from: number, to: number): number;
  /** Sends the CHATHISTORY of `page`. Its batch comes back to `pageEnded`. */
  askPage(serverId: string, page: BackfillPage): void;
  /** True for a target the backfill leaves alone: your own nick, *status, a name the Log excludes. */
  skip(serverId: string, name: string): boolean;
}

/** A target the reply to TARGETS named, with the time of its latest message. */
export interface BackfillTarget {
  name: string;
  time: number;
}

interface Run {
  timer?: unknown;
  /** The targets still to page through, the one in progress first. */
  targets: string[];
  /** Every target the replies to TARGETS named, so one on two pages is paged once. */
  named: Set<string>;
  /** The time range and limit of the TARGETS request in flight, while one is. */
  asking?: { from: number; to: number; limit: number };
}

export class Backfill {
  private runs = new Map<string, Run>();

  private readonly startAfterMs: number;

  /** `startAfterMs`: START_AFTER_MS, unless a test passes a shorter one. */
  constructor(
    private readonly log: BackfillLog,
    private readonly host: BackfillHost,
    private readonly clock: Clock = systemClock,
    options: { startAfterMs?: number } = {},
  ) {
    this.startAfterMs = options.startAfterMs ?? START_AFTER_MS;
  }

  /** The connection is ready (its 005 named the Network): the backfill starts soon. */
  ready(serverId: string): void {
    this.stop(serverId);
    if (this.log.backfilled(serverId)) return;
    const run: Run = { targets: [], named: new Set() };
    this.runs.set(serverId, run);
    run.timer = this.clock.setTimeout(() => {
      run.timer = undefined;
      // A little past honk's clock: the server's may be ahead of it.
      this.askTargets(serverId, run, BACKFILL_SINCE, this.clock.now() + MAX_AHEAD_MS);
    }, this.startAfterMs);
  }

  /** The connection is gone: the backfill goes on at the next start. */
  stop(serverId: string): void {
    const run = this.runs.get(serverId);
    if (run?.timer !== undefined) this.clock.clearTimeout(run.timer);
    this.runs.delete(serverId);
  }

  private askTargets(serverId: string, run: Run, from: number, to: number): void {
    run.asking = { from, to, limit: this.host.askTargets(serverId, from, to) };
  }

  /**
   * The reply to TARGETS came. A full one may have left targets out: the next request
   * starts at the latest time it named (the reply is in time order), so a target with
   * that same time is not lost.
   */
  targetsCame(serverId: string, targets: readonly BackfillTarget[]): void {
    const run = this.runs.get(serverId);
    const asking = run?.asking;
    if (!run || !asking) return;
    run.asking = undefined;
    for (const { name } of targets) {
      if (run.named.has(name)) continue;
      run.named.add(name);
      if (!this.host.skip(serverId, name)) run.targets.push(name);
    }
    const latest = Math.max(...targets.map((t) => t.time));
    if (targets.length >= asking.limit && latest > asking.from) {
      return this.askTargets(serverId, run, latest, asking.to);
    }
    this.nextTarget(serverId, run);
  }

  /** The server sent a FAIL for TARGETS: no backfill on this connection. */
  targetsFailed(serverId: string): void {
    this.stop(serverId);
  }

  /**
   * The server sent a FAIL for `page`. Asking again would most likely fail again (a
   * service nick keeps no History), so the target is done.
   */
  pageFailed(serverId: string, page: BackfillPage): void {
    const run = this.runs.get(serverId);
    if (run && run.targets[0] === page.target) this.targetDone(serverId, run);
  }

  /**
   * A page of `page.target` came back. The next page asks before its oldest Line, with
   * PAGE_OVERLAP_MS, and never from where the last one did. An empty page is the end of
   * the target's History. So is a page honk cut short (a stream limit): it lost the
   * newest Lines of its range, and the next page would leave them out for good.
   */
  pageEnded(serverId: string, page: BackfillPage, result: BackfillResult): void {
    const run = this.runs.get(serverId);
    if (!run || run.targets[0] !== page.target) return;
    if (result.lines === 0 || result.times.length === 0 || result.incomplete) {
      return this.targetDone(serverId, run);
    }
    const oldest = Math.min(...result.times);
    const before = Math.min(oldest + PAGE_OVERLAP_MS, (page.before ?? Infinity) - 1);
    if (!this.ask(serverId, page.target, before)) this.targetDone(serverId, run);
  }

  /** Goes on with the next target. */
  private targetDone(serverId: string, run: Run): void {
    run.targets.shift();
    this.nextTarget(serverId, run);
  }

  /**
   * Asks the first page of the next target, from the oldest Line the Log has of it, or
   * marks the Network done when none is left.
   */
  private nextTarget(serverId: string, run: Run): void {
    for (let target = run.targets[0]; target !== undefined; target = run.targets[0]) {
      const { oldest } = this.log.extent(serverId, target);
      if (this.ask(serverId, target, oldest === undefined ? undefined : oldest + PAGE_OVERLAP_MS)) return;
      run.targets.shift();
    }
    this.log.setBackfilled(serverId, this.clock.now());
    this.runs.delete(serverId);
  }

  /**
   * Asks a page of `target` before `before` (LATEST when unset), at most what is left
   * below MAX_BACKFILL_LINES. False if the Buffer has that many already.
   */
  private ask(serverId: string, target: string, before: number | undefined): boolean {
    const left = MAX_BACKFILL_LINES - this.log.extent(serverId, target).lines;
    if (left <= 0) return false;
    this.host.askPage(serverId, { target, before, limit: Math.min(BACKFILL_PAGE, left) });
    return true;
  }
}

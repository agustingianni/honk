/**
 * The backfill: once per Network, honk copies all the History the server keeps into the
 * Log, up to MAX_BACKFILL_LINES per Buffer (#243). Without it, the first start logs only
 * the latest 50 Lines of each channel it joins, and no DM that is not open.
 *
 *   CHATHISTORY TARGETS timestamp=2000-01-01T00:00:00.000Z timestamp=<now + 1 h> 100
 *     -> #honk, dave, ...   (more pages, from the latest time named, while a page names new ones)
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
 * It needs draft/chathistory and labeled-response: each request carries a label, so
 * its reply is never taken for the History of a JOIN or of the DMs you missed.
 *
 * Retention: paging stops at the oldest Chat line the Log keeps, and the cap counts
 * Chat lines only, since Events go sooner. A target that ends early (a FAIL, a page
 * honk cut short) leaves the Network not done, so the next start tries it again.
 *
 * It starts START_AFTER_MS after the connection is ready, so the joins and their
 * History go first, and every request goes on the background lane. Once every target
 * is done, the Log keeps that the Network is backfilled (network.backfilled_at), and it
 * never runs again: the Sync marker's fills take over (see logSync.ts). A quit in the
 * middle leaves it unset, so the next start goes on paging back from the oldest Line
 * of each target.
 */

import { MAX_AHEAD_MS, systemClock, type Clock } from "../clock.ts";
import { type HistoryPage, PAGE_OVERLAP_MS, SETTLE_MS } from "./logSync.ts";

/** The most Lines the backfill brings a Buffer to. */
export const MAX_BACKFILL_LINES = 10_000;
/** Lines asked for in each page. The server's page cap may lower it. */
export const BACKFILL_PAGE = 100;
/** Targets asked for in each CHATHISTORY TARGETS. The server's page cap may lower it. */
export const BACKFILL_TARGETS = 100;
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

/** What the backfill reads from and writes to the Log. */
export interface BackfillLog {
  /** True once the Network's backfill is done, or when the Log can't be written. */
  backfilled(serverId: string): boolean;
  setBackfilled(serverId: string, time: number): void;
  /**
   * How many Chat lines the Log has of Buffer `name`, and the time of its oldest Line.
   * Undefined when it can't tell: a failed read, or writes that fail, so what the
   * backfill brings may never land.
   */
  extent(serverId: string, name: string): { lines: number; oldest?: number } | undefined;
  /** The time before which the Log keeps no Chat lines (its Retention), or undefined if it keeps them all. */
  keepsSince(): number | undefined;
}

/** What the backfill sends, through IrcManager. */
export interface BackfillHost {
  /** Sends CHATHISTORY TARGETS for `from` to `to`. Its reply comes back to `targetsCame`; a FAIL to `stop`. */
  askTargets(serverId: string, from: number, to: number): void;
  /** Sends the CHATHISTORY of `page`. Its batch comes back to `pageEnded`. */
  askPage(serverId: string, page: BackfillPage): void;
  /** True for a target the backfill leaves alone: your own nick, or *status. */
  skip(serverId: string, name: string): boolean;
  /** `name` folded with the server's casemapping. See nameKey. */
  key(serverId: string, name: string): string;
}

/** A target the reply to TARGETS named, with the time of its latest message if the reply gave one. */
export interface BackfillTarget {
  name: string;
  time?: number;
}

interface Run {
  timer?: unknown;
  /** The targets still to page through, the one in progress first. */
  targets: string[];
  /** Every target the replies to TARGETS named, as nameKey, so one on two pages is paged once. */
  named: Set<string>;
  /** A target ended before its History did: the Network is not done, and the next start tries again. */
  unfinished: boolean;
  /** The time range of the TARGETS request in flight, while one is. */
  asking?: { from: number; to: number };
}

export class Backfill {
  private runs = new Map<string, Run>();

  private readonly clock: Clock;
  private readonly startAfterMs: number;

  /** `startAfterMs`: START_AFTER_MS, unless a test passes a shorter one. */
  constructor(
    private readonly log: BackfillLog,
    private readonly host: BackfillHost,
    options: { clock?: Clock; startAfterMs?: number } = {},
  ) {
    this.clock = options.clock ?? systemClock;
    this.startAfterMs = options.startAfterMs ?? START_AFTER_MS;
  }

  /** The connection is ready (its 005 named the Network): the backfill starts soon. */
  ready(serverId: string): void {
    this.stop(serverId);
    if (this.log.backfilled(serverId)) return;
    const run: Run = { targets: [], named: new Set(), unfinished: false };
    this.runs.set(serverId, run);
    run.timer = this.clock.setTimeout(() => {
      run.timer = undefined;
      // A little past honk's clock: the server's may be ahead of it.
      this.askTargets(serverId, run, BACKFILL_SINCE, this.clock.now() + MAX_AHEAD_MS);
    }, this.startAfterMs);
  }

  /** The connection is gone, or TARGETS failed: the backfill goes on at the next start. */
  stop(serverId: string): void {
    const run = this.runs.get(serverId);
    if (run?.timer !== undefined) this.clock.clearTimeout(run.timer);
    this.runs.delete(serverId);
  }

  private askTargets(serverId: string, run: Run, from: number, to: number): void {
    run.asking = { from, to };
    this.host.askTargets(serverId, from, to);
  }

  /**
   * The reply to TARGETS came. While a reply names new targets, the next request starts
   * at the latest time it named (the reply is in time order), so a target with that same
   * time is not lost. A short reply is not the end: a server may cap its replies.
   */
  targetsCame(serverId: string, targets: readonly BackfillTarget[]): void {
    const run = this.runs.get(serverId);
    const asking = run?.asking;
    if (!run || !asking) return;
    run.asking = undefined;
    let named = false;
    let latest = -Infinity;
    for (const { name, time } of targets) {
      if (time !== undefined) latest = Math.max(latest, time);
      const key = this.host.key(serverId, name);
      if (run.named.has(key)) continue;
      run.named.add(key);
      named = true;
      if (!this.host.skip(serverId, name)) run.targets.push(name);
    }
    if (named && latest > asking.from) return this.askTargets(serverId, run, latest, asking.to);
    this.nextTarget(serverId, run);
  }

  /**
   * The server sent a FAIL for `page`. The other targets go on; this one waits for the
   * next start, as the FAIL may not come again.
   */
  pageFailed(serverId: string, page: BackfillPage): void {
    const run = this.runs.get(serverId);
    if (run && run.targets[0] === page.target) this.targetDone(serverId, run, false);
  }

  /**
   * A page of `page.target` came back. The next page asks before its oldest Line, with
   * PAGE_OVERLAP_MS, and never from where the last one did. The target is done at an
   * empty page, or a page past the Log's Retention. A page honk cut short (a stream
   * limit) lost the newest Lines of its range, and one with no server times can't say
   * where the next page starts: the target waits for the next start.
   */
  pageEnded(serverId: string, page: BackfillPage, result: HistoryPage): void {
    const run = this.runs.get(serverId);
    if (!run || run.targets[0] !== page.target) return;
    if (result.lines === 0) return this.targetDone(serverId, run, true);
    if (result.times.length === 0 || result.incomplete) return this.targetDone(serverId, run, false);
    const oldest = Math.min(...result.times);
    if (oldest < (this.log.keepsSince() ?? -Infinity)) return this.targetDone(serverId, run, true);
    const before = Math.min(oldest + PAGE_OVERLAP_MS, (page.before ?? Infinity) - 1);
    const asked = this.ask(serverId, page.target, before);
    if (asked === "unknown") this.stop(serverId);
    else if (asked === "full") this.targetDone(serverId, run, true);
  }

  /** Goes on with the next target. `complete`: the target's History is all in the Log. */
  private targetDone(serverId: string, run: Run, complete: boolean): void {
    run.unfinished ||= !complete;
    run.targets.shift();
    this.nextTarget(serverId, run);
  }

  /**
   * Asks the first page of the next target, from the oldest Line the Log has of it. When
   * none is left, marks the Network done, unless a target ended early.
   */
  private nextTarget(serverId: string, run: Run): void {
    for (let target = run.targets[0]; target !== undefined; target = run.targets[0]) {
      const extent = this.log.extent(serverId, target);
      const oldest = extent?.oldest;
      const asked = this.ask(serverId, target, oldest === undefined ? undefined : oldest + PAGE_OVERLAP_MS, extent);
      if (asked === "unknown") return this.stop(serverId);
      if (asked === "asked") return;
      run.targets.shift();
    }
    if (!run.unfinished) this.log.setBackfilled(serverId, this.clock.now());
    this.runs.delete(serverId);
  }

  /**
   * Asks a page of `target` before `before` (LATEST when unset), at most what is left
   * below MAX_BACKFILL_LINES. "full" if the Buffer has that many already, "unknown" if
   * the Log can't tell. `extent`: the Log's extent of `target`, if the caller read it.
   */
  private ask(
    serverId: string,
    target: string,
    before: number | undefined,
    extent = this.log.extent(serverId, target),
  ): "asked" | "full" | "unknown" {
    if (!extent) return "unknown";
    const left = MAX_BACKFILL_LINES - extent.lines;
    if (left <= 0) return "full";
    this.host.askPage(serverId, { target, before, limit: Math.min(BACKFILL_PAGE, left) });
    return "asked";
  }
}

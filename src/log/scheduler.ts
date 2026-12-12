/**
 * Runs the writes of many Logs that share one process, as a hosted shard of Cores does.
 * Alone, a Log writes on its own timer and SQLite checkpoints inside a commit; that is
 * fine for one person. With 100 Logs on one thread, the timers line up and a checkpoint
 * lands in a random commit, and every user's chat waits for both.
 *
 * With a scheduler, a Log asks for its write instead of writing at once. The scheduler
 * writes the Logs that asked, oldest request first, for at most `sliceMs` in one turn of
 * the event loop, and goes on in the next turn. It also turns SQLite's own checkpoints
 * off. Every `checkpointEveryMs` it checkpoints the one Log that wrote the most Lines
 * since its last checkpoint, if that is at least `checkpointAfterLines`: a checkpoint
 * copies what the -wal file holds, so each one stays small however busy a Log is.
 *
 *   const scheduler = new LogScheduler();
 *   openLog(path, settings, { scheduler });   // for each tenant
 */

import { type Clock, systemClock } from "../clock.ts";

/** What the scheduler needs from a Log. */
export interface ScheduledLog {
  /** Writes some of what waits; asks again for the rest. */
  writeSome(): void;
  checkpoint(): void;
  /** Lines written since the last checkpoint. */
  readonly uncheckpointed: number;
}

export interface LogSchedulerOptions {
  /** The most time spent writing in one turn of the event loop. */
  sliceMs?: number;
  /** How often the scheduler looks for a Log to checkpoint. */
  checkpointEveryMs?: number;
  /** A Log is checkpointed once it wrote this many Lines since its last checkpoint. */
  checkpointAfterLines?: number;
  /**
   * How long a Log's Lines wait before their write, about. Longer means bigger and
   * fewer transactions, which cost much less per Line, and more Lines lost in a crash
   * (a server with History sends them again).
   */
  flushMs?: number;
  /** The checkpoint timer's clock. Tests pass a fake one. */
  clock?: Clock;
  /** A Log's write threw: a bug, since a Log reports its own write errors. */
  onBug?: (err: unknown) => void;
}

/** Time spent in writes and checkpoints since the last reset, for measurements. */
export interface LogSchedulerStats {
  flushes: number;
  flushMs: number;
  flushMaxMs: number;
  checkpoints: number;
  checkpointMs: number;
  checkpointMaxMs: number;
}

const noStats = (): LogSchedulerStats => ({ flushes: 0, flushMs: 0, flushMaxMs: 0, checkpoints: 0, checkpointMs: 0, checkpointMaxMs: 0 });

export class LogScheduler {
  stats: LogSchedulerStats = noStats();
  readonly flushMs: number;
  private readonly sliceMs: number;
  private readonly checkpointEveryMs: number;
  private readonly checkpointAfterLines: number;
  private readonly onBug: (err: unknown) => void;
  /** Logs that asked to write, in the order they asked. A Set keeps that order. */
  private readonly waiting = new Set<ScheduledLog>();
  private readonly logs: ScheduledLog[] = [];
  private running = false;
  private readonly clock: Clock;
  private checkpointTimer: unknown;

  constructor(options: LogSchedulerOptions = {}) {
    this.sliceMs = options.sliceMs ?? 4;
    this.checkpointEveryMs = options.checkpointEveryMs ?? 250;
    this.checkpointAfterLines = options.checkpointAfterLines ?? 200;
    this.flushMs = options.flushMs ?? 1000;
    this.onBug = options.onBug ?? (() => {});
    this.clock = options.clock ?? systemClock;
  }

  add(log: ScheduledLog): void {
    this.logs.push(log);
    if (this.checkpointTimer === undefined) this.armCheckpoint();
  }

  private armCheckpoint(): void {
    this.checkpointTimer = this.clock.setTimeout(() => {
      this.checkpointMost();
      this.armCheckpoint();
    }, this.checkpointEveryMs);
    // Open Logs alone don't keep the process alive.
    (this.checkpointTimer as { unref?: () => void }).unref?.();
  }

  remove(log: ScheduledLog): void {
    this.waiting.delete(log);
    const i = this.logs.indexOf(log);
    if (i >= 0) this.logs.splice(i, 1);
    if (this.logs.length === 0 && this.checkpointTimer !== undefined) {
      this.clock.clearTimeout(this.checkpointTimer);
      this.checkpointTimer = undefined;
    }
  }

  /** `log` has Lines waiting. It writes in this turn's slice or a later one. */
  request(log: ScheduledLog): void {
    this.waiting.add(log);
    if (this.running) return;
    this.running = true;
    setImmediate(() => this.run());
  }

  private run(): void {
    const start = performance.now();
    for (const log of this.waiting) {
      this.waiting.delete(log);
      const t = performance.now();
      try {
        log.writeSome();
      } catch (e) {
        // The other Logs still write.
        this.onBug(e);
      }
      const ms = performance.now() - t;
      this.stats.flushes++;
      this.stats.flushMs += ms;
      this.stats.flushMaxMs = Math.max(this.stats.flushMaxMs, ms);
      if (performance.now() - start >= this.sliceMs) break;
    }
    if (this.waiting.size > 0) setImmediate(() => this.run());
    else this.running = false;
  }

  private checkpointMost(): void {
    let most: ScheduledLog | undefined;
    for (const log of this.logs) if (!most || log.uncheckpointed > most.uncheckpointed) most = log;
    if (!most || most.uncheckpointed < this.checkpointAfterLines) return;
    const t = performance.now();
    most.checkpoint();
    const ms = performance.now() - t;
    this.stats.checkpoints++;
    this.stats.checkpointMs += ms;
    this.stats.checkpointMaxMs = Math.max(this.stats.checkpointMaxMs, ms);
  }

  resetStats(): void {
    this.stats = noStats();
  }
}

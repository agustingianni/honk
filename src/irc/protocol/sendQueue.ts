/**
 * The send path (#163). Outgoing lines go in three lanes:
 *
 * 1. "immediate": PONG, and every line before 001. It skips all pacing.
 * 2. "user": what the user typed.
 * 3. "background": History fills, MARKREAD and WHO. It waits for the user lane.
 *
 * Two limits pace the user and background lanes:
 *
 * - A token bucket: `burst` lines at once, then `perSecond`. SAFERATE turns it off.
 * - A window: at most `bytes` and `lines` that the server has not confirmed yet. A
 *   marker PING after them confirms them, since a server answers PING only after it
 *   has handled every line before it. SAFERATE does not turn it off.
 *
 * No fixed line rate was safe on all lab servers. UnrealIRCd handles one 400-byte
 * PRIVMSG per 5 s and drops the client when its 8000-byte receive queue fills
 * ("Excess Flood"). InspIRCd sends SAFERATE but drops at 10 KB ("RecvQ exceeded").
 * Only the window is safe on both. With both limits, a paste of 50 lines went through
 * on all six servers.
 */

import type { Clock } from "../../clock.ts";
import { byteLength } from "./splitter.ts";
import { after } from "./timer.ts";

export type Lane = "immediate" | "user" | "background";

export interface Rate {
  readonly burst: number;
  readonly perSecond: number;
}

export interface Window {
  readonly bytes: number;
  readonly lines: number;
}

export const DEFAULT_RATE: Rate = { burst: 5, perSecond: 1 };
/** Below UnrealIRCd's receive queue (8000 bytes), InspIRCd's (10 KB), and Solanum's 20 queued lines. */
export const DEFAULT_WINDOW: Window = { bytes: 4096, lines: 10 };
/**
 * How long a batch waits after the server confirmed the batch before it.
 * UnrealIRCd charges a batch up to 15 s of fake lag and lets a client run 10 s ahead
 * (multiline.c). Sent right after the PONG, the next batch's PONG comes 15 s later, and
 * the delivery check takes the link for dead. 5 s later, it comes in about 10 s.
 */
export const BATCH_PAUSE_MS = 5_000;

/** One entry of a lane: it goes out whole. `batch`: from pushGroup. */
interface Group {
  readonly lines: readonly string[];
  readonly batch: boolean;
}

/** The token of a window marker: "PING :honk-w7". */
const markerToken = (seq: number): string => `honk-w${seq}`;
const MARKER = /^honk-w(\d+)$/;

/** True for a window marker line, "PING :honk-w7". */
export const isMarker = (line: string): boolean => line.startsWith("PING :honk-w") && MARKER.test(line.slice(6));

interface Segment {
  readonly seq: number;
  readonly bytes: number;
  readonly lines: number;
}

export class SendQueue {
  /** Each entry goes out whole: one line, or the lines of a group (see pushGroup). */
  private readonly user: Group[] = [];
  private readonly background: Group[] = [];
  private tokens: number;
  private last: number;
  /** When the drain timer fires (see wakeIn); Infinity when none is set. */
  private wakeAt = Infinity;
  /**
   * When the server confirmed the last batch (with no window: when it left). Infinity
   * while a batch is out and not confirmed.
   */
  private batchDoneAt = -Infinity;
  private markSet = false;
  /** Lines sent since the last marker. */
  private open = { bytes: 0, lines: 0 };
  /** Marked segments that wait for their PONG. */
  private readonly unconfirmed: Segment[] = [];
  private seq = 0;

  constructor(
    private readonly write: (line: string, lane: Lane) => void,
    private readonly clock: Clock,
    private readonly signal: AbortSignal,
    private rate: Rate | undefined,
    private readonly window?: Window,
    private readonly batchPauseMs = BATCH_PAUSE_MS,
  ) {
    this.tokens = rate?.burst ?? 0;
    this.last = clock.now();
  }

  push(line: string, lane: Lane): void {
    if (this.signal.aborted) return;
    if (lane === "immediate") return this.write(line, lane);
    this.enqueue({ lines: [line], batch: false }, lane);
  }

  /**
   * Lines that go out together, with nothing between them: a draft/multiline batch.
   * ergo ends a batch with FAIL when any other command, a window marker too, comes
   * while it is open (irc/commands.go). The group waits for one token and spends one
   * per line, down to 0 at most. It goes past the window when nothing else is in
   * flight, as one big line does. After another batch, it waits until the server has
   * confirmed that one, and then `batchPauseMs` (BATCH_PAUSE_MS) more. Lines pushed
   * after it wait behind it, so the order stays. With no window, nothing waits for the
   * server: the pause counts from when the batch before left.
   */
  pushGroup(lines: readonly string[], lane: Exclude<Lane, "immediate">): void {
    if (lines.length > 0) this.enqueue({ lines, batch: true }, lane);
  }

  private enqueue(group: Group, lane: Exclude<Lane, "immediate">): void {
    if (this.signal.aborted) return;
    (lane === "user" ? this.user : this.background).push(group);
    this.drain();
  }

  /** `undefined` turns the bucket off (SAFERATE). The window stays. */
  setRate(rate: Rate | undefined): void {
    this.rate = rate;
    this.tokens = Math.min(this.tokens, rate?.burst ?? 0);
    this.drain();
  }

  /**
   * A PONG came. When `token` is one of our markers, everything up to it is confirmed.
   * Returns false for any other token.
   */
  pong(token: string): boolean {
    const m = MARKER.exec(token);
    if (!m) return false;
    const seq = Number(m[1]);
    while ((this.unconfirmed[0]?.seq ?? Infinity) <= seq) this.unconfirmed.shift();
    if (this.batchDoneAt === Infinity && this.unconfirmed.length === 0 && this.open.lines === 0) {
      this.batchDoneAt = this.clock.now();
    }
    this.drain();
    return true;
  }

  get queued(): number {
    let n = 0;
    for (const group of this.user) n += group.lines.length;
    for (const group of this.background) n += group.lines.length;
    return n;
  }

  /** Bytes and lines sent and not confirmed yet. */
  get inFlight(): { bytes: number; lines: number } {
    let { bytes, lines } = this.open;
    for (const s of this.unconfirmed) {
      bytes += s.bytes;
      lines += s.lines;
    }
    return { bytes, lines };
  }

  /** Drops what is still queued, on disconnect. Returns how many lines it dropped. */
  clear(): number {
    const n = this.queued;
    this.user.length = 0;
    this.background.length = 0;
    return n;
  }

  private drain(): void {
    if (this.signal.aborted) return;
    const rate = this.rate;
    if (rate) {
      const now = this.clock.now();
      this.tokens = Math.min(rate.burst, this.tokens + ((now - this.last) / 1000) * rate.perSecond);
      this.last = now;
    }
    for (;;) {
      const lane: Lane = this.user.length > 0 ? "user" : "background";
      const queue = lane === "user" ? this.user : this.background;
      const entry = queue[0];
      if (entry === undefined) break;
      const group = entry.lines;
      if (entry.batch && !this.batchMayGo()) break;
      if (rate && this.tokens < 1) break;
      let size = 0;
      for (const line of group) size += byteLength(line) + 2;
      if (this.window) {
        const f = this.inFlight;
        if (f.lines > 0 && (f.bytes + size > this.window.bytes || f.lines + group.length > this.window.lines)) {
          this.mark(); // wait for the PONG; pong() drains again
          break;
        }
      }
      queue.shift();
      // No debt below 0: after a batch of 100 lines, the next line waits a second, not
      // 100. The window still bounds what is in flight.
      if (rate) this.tokens = Math.max(0, this.tokens - group.length);
      this.open.bytes += size;
      this.open.lines += group.length;
      for (const line of group) this.write(line, lane);
      if (entry.batch) this.batchDoneAt = this.window ? Infinity : this.clock.now();
    }
    // The queue is empty: one marker after this burst. A paste pushes many lines in one
    // tick, so the marker waits for a microtask. It also says when the server has
    // handled them all.
    if (this.idle && this.open.lines > 0 && !this.markSet) {
      this.markSet = true;
      queueMicrotask(() => {
        this.markSet = false;
        if (!this.signal.aborted && this.idle) this.mark();
      });
    }
    if (rate && !this.idle && this.tokens < 1) this.wakeIn(Math.ceil(((1 - this.tokens) / rate.perSecond) * 1000));
  }

  /** Nothing is queued. */
  private get idle(): boolean {
    return this.user.length === 0 && this.background.length === 0;
  }

  /** Drains again in `ms`, unless a drain is already set to come sooner. */
  private wakeIn(ms: number): void {
    const at = this.clock.now() + ms;
    if (at >= this.wakeAt) return;
    this.wakeAt = at;
    after(
      this.clock,
      ms,
      () => {
        if (this.wakeAt === at) this.wakeAt = Infinity;
        this.drain();
      },
      this.signal,
    );
  }

  /**
   * True when a batch may go: the server confirmed the batch before, and `batchPauseMs`
   * has passed since. Otherwise it sends a marker or sets a timer, and false.
   */
  private batchMayGo(): boolean {
    if (this.batchDoneAt === Infinity) {
      this.mark(); // wait for the PONG; pong() drains again
      return false;
    }
    const wait = this.batchDoneAt + this.batchPauseMs - this.clock.now();
    if (wait <= 0) return true;
    this.wakeIn(wait);
    return false;
  }

  private mark(): void {
    if (!this.window || this.open.lines === 0) return;
    const seg = { seq: ++this.seq, ...this.open };
    this.unconfirmed.push(seg);
    this.open = { bytes: 0, lines: 0 };
    this.write(`PING :${markerToken(seg.seq)}`, "immediate");
  }
}

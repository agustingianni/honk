/**
 * Dispatch: one ordered stream of everything the server sends. Each line goes at once,
 * synchronously and in wire order, to every listener. No line is held back, so no line
 * can be lost (#149, #44): every loss found in other clients came from holding lines
 * back until their batch ended.
 *
 * Batches are tracked, so each line knows its innermost batch. When a batch closes,
 * one more delivery carries the whole tree:
 *
 *   BATCH +h chathistory #honk      -> line (no batch)
 *   @batch=h PRIVMSG #honk :hi      -> line, batch "chathistory"
 *   BATCH -h                        -> line, then { kind: "batch", batch: <the tree> }
 */

import type { Encoding } from "./framer.ts";
import { parseServerTime, type Message } from "./message.ts";

export interface Batch {
  readonly ref: string;
  /** "chathistory", "draft/multiline", "netsplit", "znc.in/playback", or any other. */
  readonly type: string;
  readonly params: readonly string[];
  /** Tags of the "BATCH +ref" line (label, msgid, ...). */
  readonly tags: ReadonlyMap<string, string>;
  readonly parent: Batch | undefined;
  /** Lines and inner batches, in arrival order. The BATCH lines are not included. */
  readonly items: readonly (Line | Batch)[];
  /** False while open. */
  readonly closed: boolean;
  /** True when honk closed it (a limit or a disconnect), not the server. */
  readonly incomplete: boolean;
}

export interface Line {
  readonly kind: "line";
  readonly msg: Message;
  /** The innermost open batch this line belongs to. */
  readonly batch: Batch | undefined;
  /** server-time, or the time it arrived. */
  readonly time: number;
  readonly timeFromServer: boolean;
  readonly encoding: Encoding;
}

/** A batch ended: by "BATCH -ref" (right after that line), by a limit, or by a disconnect. */
export interface BatchClosed {
  readonly kind: "batch";
  readonly batch: Batch;
}

export type Incoming = Line | BatchClosed;
export type Listener = (i: Incoming) => void;

/** Limits that close a batch the server leaves open (#167). No lab server does. */
export interface StreamLimits {
  /** A root batch with no new line for this long is closed. */
  readonly idleMs: number;
  /** A root batch over this many lines (inner batches included) is closed. */
  readonly maxLines: number;
  /** With more open batches than this, the oldest root is closed. */
  readonly maxOpen: number;
}

export const DEFAULT_LIMITS: StreamLimits = { idleMs: 60_000, maxLines: 10_000, maxOpen: 64 };

const isLine = (item: Line | Batch): item is Line => "kind" in item;

/** The batch of this type that `i` is in, at any depth. */
export function batchOf(i: Incoming, type: string): Batch | undefined {
  for (let b = i.batch; b; b = b.parent) if (b.type === type) return b;
  return undefined;
}

/**
 * Batch types that hold History. Their lines must not change live state, and the
 * history code takes them whole from the closed batch. ergo's event-playback puts real
 * JOIN and MODE lines in them. ZNC's buffer replay is `znc.in/playback`.
 */
export const HISTORY_TYPES: readonly string[] = ["chathistory", "znc.in/playback"];

/** The History batch `i` is in, if any. For a closed batch, the batch itself or an outer one. */
export function historyOf(i: Incoming): Batch | undefined {
  for (let b: Batch | undefined = i.batch; b; b = b.parent) if (HISTORY_TYPES.includes(b.type)) return b;
  return undefined;
}

/** Every line of a batch tree, depth first, in arrival order. */
export function* linesOf(b: Batch): Generator<Line> {
  for (const item of b.items) {
    if (isLine(item)) yield item;
    else yield* linesOf(item);
  }
}

interface OpenBatch {
  ref: string;
  type: string;
  params: readonly string[];
  tags: ReadonlyMap<string, string>;
  parent: OpenBatch | undefined;
  items: (Line | OpenBatch)[];
  closed: boolean;
  incomplete: boolean;
  /** Only used on roots. */
  lines: number;
  lastSeen: number;
}

const rootOf = (b: OpenBatch): OpenBatch => (b.parent ? rootOf(b.parent) : b);

export class Stream {
  private readonly listeners = new Set<Listener>();
  /**
   * Open batches by ref. A ref is forgotten when its batch closes: ZNC uses a ref again
   * (the md5 of the target), and later lines with a ref honk closed are plain lines.
   */
  private readonly open = new Map<string, OpenBatch>();

  constructor(
    private readonly now: () => number,
    private readonly onBug: (err: unknown, i: Incoming) => void,
    private readonly limits: StreamLimits = DEFAULT_LIMITS,
  ) {}

  /** Adds a listener. Returns a function that removes it. */
  listen(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get openBatches(): number {
    return this.open.size;
  }

  /** One parsed line from the server, in wire order. */
  receive(msg: Message, encoding: Encoding = "utf-8"): void {
    const ref = msg.tags.get("batch");
    const parent = ref === undefined ? undefined : this.open.get(ref);
    const serverTime = parseServerTime(msg.tags.get("time"));
    const line: Line = {
      kind: "line",
      msg,
      batch: parent,
      time: serverTime ?? this.now(),
      timeFromServer: serverTime !== undefined,
      encoding,
    };

    let closing: OpenBatch | undefined;
    if (msg.command === "BATCH") {
      const sign = msg.params[0]?.charAt(0);
      const name = msg.params[0]?.slice(1) ?? "";
      if (sign === "-") closing = this.open.get(name);
      else if (sign === "+" && name !== "" && !this.open.has(name)) this.start(name, msg, parent);
    } else if (parent) {
      parent.items.push(line);
      const root = rootOf(parent);
      root.lines++;
      root.lastSeen = this.now();
    }

    this.deliver(line);
    if (closing) this.close(closing, false);
    if (parent && rootOf(parent).lines > this.limits.maxLines) this.close(rootOf(parent), true);
  }

  /** Closes roots that were idle too long. The session calls it from a timer. */
  sweep(): void {
    const now = this.now();
    for (const b of [...this.open.values()]) {
      if (!b.parent && !b.closed && now - b.lastSeen >= this.limits.idleMs) this.close(b, true);
    }
  }

  /** On disconnect: every open batch is closed as incomplete. */
  reset(): void {
    for (const b of [...this.open.values()]) if (!b.parent && !b.closed) this.close(b, true);
    this.open.clear();
  }

  private start(ref: string, msg: Message, parent: OpenBatch | undefined): void {
    const [, type = "", ...params] = msg.params;
    const b: OpenBatch = {
      ref,
      type,
      params,
      tags: msg.tags,
      parent,
      items: [],
      closed: false,
      incomplete: false,
      lines: 0,
      lastSeen: this.now(),
    };
    if (parent) {
      parent.items.push(b);
      rootOf(parent).lastSeen = this.now();
    }
    this.open.set(ref, b);
    if (this.open.size > this.limits.maxOpen) {
      const oldest = [...this.open.values()]
        .filter((x) => !x.parent && x !== rootOf(b))
        .sort((x, y) => x.lastSeen - y.lastSeen)[0];
      if (oldest) this.close(oldest, true);
    }
  }

  /** Closes `b` and everything inside it that is still open, innermost first. */
  private close(b: OpenBatch, byClient: boolean): void {
    for (const item of b.items) if (!("kind" in item) && !item.closed) this.close(item, byClient);
    b.closed = true;
    b.incomplete = byClient;
    this.open.delete(b.ref);
    this.deliver({ kind: "batch", batch: b });
  }

  private deliver(i: Incoming): void {
    for (const fn of this.listeners) {
      try {
        fn(i);
      } catch (err) {
        this.onBug(err, i);
      }
    }
  }
}

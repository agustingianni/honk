/**
 * request(): send a command and get a Promise of its reply. With labeled-response the
 * label alone picks the reply. Without it, a match function does. The waiter is
 * registered before the line goes out, and every request rejects on timeout, on abort
 * and on disconnect. The timeout starts when the line leaves the send queue (`sent`),
 * so a request behind a long paste is not timed out before the server has it.
 *
 *   const r = await session.request("WHOIS", ["bob"], {
 *     match: (r) => r.kind === "line" && r.line.msg.command === "318",
 *   });
 */

import type { Clock } from "../../clock.ts";
import { formatMessage, type Message, type Params } from "./message.ts";
import type { Lane } from "./sendQueue.ts";
import type { Batch, Incoming, Line } from "./stream.ts";
import { after } from "./timer.ts";

export type Reply =
  | { readonly kind: "ack"; readonly msg: Message }
  | { readonly kind: "line"; readonly line: Line }
  | { readonly kind: "batch"; readonly batch: Batch };

export interface RequestOptions {
  /** Used when the request can't be labeled. Ignored when it is. */
  readonly match?: (r: Reply) => boolean;
  /** Default 30 s, from the moment the line is sent. */
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly lane?: Lane;
}

/** The server answered with an error: FAIL, or 421 or 461 for this command. */
export class ReplyError extends Error {
  override name = "ReplyError";
  constructor(readonly msg: Message) {
    super(`${msg.command} ${msg.params.join(" ")}`);
  }
}

export class RequestTimeoutError extends Error {
  override name = "RequestTimeoutError";
}

export class DisconnectedError extends Error {
  override name = "DisconnectedError";
}

/**
 * False for commands whose reply a server or bouncer splits or doesn't label: soju
 * drops the label of a JOIN with several channels, a PART, and a PRIVMSG to several
 * targets, with no ACK. LIST's reply is too big to hold.
 */
export function canLabel(command: string, params: readonly string[]): boolean {
  const c = command.toUpperCase();
  if (c === "PART" || c === "LIST") return false;
  if ((c === "JOIN" || c === "PRIVMSG" || c === "NOTICE") && (params[0] ?? "").includes(",")) return false;
  return true;
}

interface Pending {
  readonly command: string;
  readonly line: string;
  readonly timeoutMs: number;
  /** False until the line leaves the send queue. */
  sent: boolean;
  readonly label: string | undefined;
  readonly match: ((r: Reply) => boolean) | undefined;
  readonly done: AbortController;
  resolve(r: Reply): void;
  reject(e: unknown): void;
}

export class Requests {
  private seq = 0;
  private readonly pending: Pending[] = [];

  constructor(
    private readonly send: (line: string, lane: Lane) => void,
    private readonly clock: Clock,
    /** True when replies can be matched by label: labeled-response and batch are on. */
    private readonly labels: () => boolean,
  ) {}

  get size(): number {
    return this.pending.length;
  }

  request(command: string, params: Params, o: RequestOptions = {}): Promise<Reply> {
    const label = this.labels() && canLabel(command, params) ? `h${++this.seq}` : undefined;
    if (label === undefined && !o.match) {
      return Promise.reject(new TypeError(`${command} can't be labeled here; give a match function`));
    }
    const signal = o.signal;
    if (signal?.aborted) return Promise.reject(signal.reason);
    const line = formatMessage(command, params, label ? { label } : undefined);
    return new Promise<Reply>((resolve, reject) => {
      const done = new AbortController();
      const p: Pending = {
        command: command.toUpperCase(),
        line,
        timeoutMs: o.timeoutMs ?? 30_000,
        sent: false,
        label,
        match: o.match,
        done,
        resolve,
        reject,
      };
      this.pending.push(p);
      signal?.addEventListener("abort", () => this.finish(p, signal.reason), { once: true, signal: done.signal });
      this.send(line, o.lane ?? "user");
    });
  }

  /** A line left the send queue: the timeout of its request starts now. */
  sent(line: string): void {
    if (this.pending.length === 0) return;
    const p = this.pending.find((x) => !x.sent && x.line === line);
    if (!p) return;
    p.sent = true;
    after(this.clock, p.timeoutMs, () => this.finish(p, new RequestTimeoutError(`no reply to ${p.command} in time`)), p.done.signal);
  }

  /** A stream listener. Lines and batches that no request takes are left alone. */
  readonly onIncoming = (i: Incoming): void => {
    if (this.pending.length === 0) return;
    if (i.kind === "batch") {
      const label = i.batch.tags.get("label");
      if (label !== undefined) return this.byLabel(label, { kind: "batch", batch: i.batch });
      if (i.batch.parent === undefined) this.byMatch({ kind: "batch", batch: i.batch });
      return;
    }
    const m = i.msg;
    const label = m.tags.get("label");
    if (label !== undefined) {
      if (m.command === "BATCH") return; // the closed batch comes later
      return this.byLabel(label, m.command === "ACK" ? { kind: "ack", msg: m } : { kind: "line", line: i });
    }
    if (i.batch !== undefined) return; // part of a batch: offered whole when it closes
    if (m.command === "FAIL" || ((m.command === "421" || m.command === "461") && m.params[1] !== undefined)) {
      const cmd = (m.command === "FAIL" ? m.params[0] : m.params[1])?.toUpperCase();
      const p = this.pending.find((x) => x.label === undefined && x.command === cmd);
      if (p) return this.finish(p, new ReplyError(m));
    }
    this.byMatch({ kind: "line", line: i });
  };

  /** On disconnect: every open request rejects. */
  rejectAll(err: unknown): void {
    for (const p of [...this.pending]) this.finish(p, err);
  }

  private byLabel(label: string, r: Reply): void {
    const p = this.pending.find((x) => x.label === label);
    if (!p) return; // another client's label on a bouncer, or a reply after our timeout
    if (r.kind === "line" && r.line.msg.command === "FAIL") this.finish(p, new ReplyError(r.line.msg));
    else this.finish(p, undefined, r);
  }

  private byMatch(r: Reply): void {
    const p = this.pending.find((x) => x.label === undefined && x.match?.(r));
    if (p) this.finish(p, undefined, r);
  }

  private finish(p: Pending, err?: unknown, r?: Reply): void {
    const i = this.pending.indexOf(p);
    if (i === -1) return;
    this.pending.splice(i, 1);
    p.done.abort();
    if (r) p.resolve(r);
    else p.reject(err);
  }
}

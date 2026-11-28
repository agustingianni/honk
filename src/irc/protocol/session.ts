/**
 * The session supervisor: connect, register, stay alive, back off, stop. It is the one
 * object the manager holds per Server.
 *
 * One AbortController per attempt owns its socket, its timers and its send queue.
 * Ending an attempt is one abort(), so a late line or close from an old socket finds
 * its signal aborted and does nothing.
 *
 *   const session = new Session({ host: "irc.libera.chat", port: 6697, tls: true, nick: "goose" });
 *   session.subscribe((ev) => (state = update(state, ev)));
 *   session.connect();
 *   ...
 *   session.stop("bye");
 */

import { systemClock, type Clock } from "../../clock.ts";
import type { AuthMethod } from "../../types.ts";
import { nameKey } from "../names.ts";
import { Channels } from "./channels.ts";
import type { ProtocolEvent, Snapshot } from "./events.ts";
import { decodeLine, LineFramer, type Encoding } from "./framer.ts";
import { Caps, Isupport } from "./isupport.ts";
import {
  formatMessage,
  InvalidLineError,
  parseMessage,
  parseSource,
  timestampParam,
  type Message,
  type Tags,
} from "./message.ts";
import { pong, Registration, type Fatal, type RegOut } from "./registration.ts";
import { DisconnectedError, Requests, type Reply, type RequestOptions } from "./requests.ts";
import { external, plain, type Mechanism } from "./sasl.ts";
import { DEFAULT_RATE, DEFAULT_WINDOW, SendQueue, type Lane, type Rate, type Window } from "./sendQueue.ts";
import {
  byteLength,
  MAX_SEND_BYTES,
  packJoin,
  splitAction,
  splitText,
  textBudget,
  type ChannelJoin,
  type SelfPrefix,
} from "./splitter.ts";
import type { StsStore } from "./sts.ts";
import { DEFAULT_LIMITS, historyOf, Stream, type StreamLimits } from "./stream.ts";
import { after } from "./timer.ts";
import { isCertError, tcpTransport, type Link, type Target, type Transport } from "./transport.ts";
import { view } from "./view.ts";

export type SessionState =
  | { readonly kind: "idle" }
  | {
      readonly kind: "connecting";
      readonly attempt: number;
      readonly host: string;
      readonly port: number;
      readonly tls: boolean;
    }
  | { readonly kind: "registering"; readonly attempt: number }
  | { readonly kind: "registered"; readonly nick: string; readonly since: number }
  | {
      readonly kind: "waiting";
      readonly attempt: number;
      readonly retryAt: number;
      readonly why: string;
      /** The socket or TLS error code, such as "ECONNREFUSED" or "CERT_HAS_EXPIRED". */
      readonly code?: string;
    }
  | { readonly kind: "stopped"; readonly why: string; readonly fatal?: Fatal; readonly code?: string };

/** What the session saw and did, for a debug log or a lab transcript. Secrets are hidden. */
export type Trace =
  | { readonly kind: "in"; readonly text: string; readonly encoding: Encoding }
  | { readonly kind: "out"; readonly text: string }
  | { readonly kind: "note"; readonly text: string };

export interface Timeouts {
  readonly connect: number;
  readonly register: number;
  /** Send PING after this much silence. */
  readonly pingAfter: number;
  /** No line this long after our PING: the link is dead. */
  readonly pongWait: number;
  /** Registered this long: the backoff starts over. */
  readonly stable: number;
  /** No answer during SASL this long: the services are hung. Solanum closes the link after 38 s with no reason. */
  readonly sasl: number;
  /** The NickServ method: the longest wait for 900 before `ready`. A wrong password gets only a NOTICE. */
  readonly identify: number;
  /** The longest wait for the PONG that ends a Bouncer's replay. */
  readonly replay: number;
}

export const DEFAULT_TIMEOUTS: Timeouts = {
  connect: 15_000,
  register: 60_000,
  pingAfter: 60_000,
  pongWait: 30_000,
  stable: 60_000,
  sasl: 20_000,
  identify: 10_000,
  replay: 30_000,
};

export const READ_MARKER_CAP = "draft/read-marker";

/** The caps honk asks for when offered. Never "all": ergo drops a client that asks for ergo.chat/nope. */
export const DEFAULT_CAPS: readonly string[] = [
  "account-notify",
  "account-tag",
  "away-notify",
  "batch",
  "cap-notify",
  "chghost",
  "echo-message",
  "extended-join",
  "invite-notify",
  "labeled-response",
  "message-tags",
  "multi-prefix",
  "server-time",
  "setname",
  "standard-replies",
  "userhost-in-names",
  "draft/chathistory",
  "draft/event-playback",
  "draft/message-redaction",
  READ_MARKER_CAP,
];

/**
 * Caps the layer can take but honk does not handle yet. Add them to `caps` when it
 * does: "draft/multiline" (sending), "soju.im/bouncer-networks" (one Server per
 * network). A Bouncer is still detected without them, from the offered caps.
 */
export const LATER_CAPS: readonly string[] = ["draft/multiline", "soju.im/bouncer-networks"];

/**
 * The PING tokens the layer uses and owns. A PONG with one of them is the layer's.
 * Others, such as delivery.ts's "honk-<n>", are left to the manager.
 *
 *   honk-live-<n>     liveness, after 60 s of silence
 *   honk-w<n>         a window marker (sendQueue.ts)
 *   honk-replay-<n>   the fence after a Bouncer's replay (#51)
 */
export const LAYER_TOKEN = /^honk-(live-\d+|w\d+|replay-\d+)$/;

export interface SessionOptions {
  readonly host: string;
  readonly port: number;
  readonly tls: boolean;
  /** An extra CA (PEM). */
  readonly ca?: string;
  /** A client certificate and key (PEM), for saslExternal. */
  readonly cert?: string;
  readonly key?: string;
  readonly nick: string;
  /** Also the account name for SASL PLAIN and NickServ. Default: the nick. */
  readonly username?: string;
  readonly realname?: string;
  /** The account password, used as `authMethod` says. Same names as honk's config. */
  readonly password?: string;
  /** PASS, sent before NICK. */
  readonly serverPassword?: string;
  /** Default: "sasl" when there is a password. */
  readonly authMethod?: AuthMethod;
  readonly caps?: readonly string[];
  /** Token bucket for the user and background lanes. `false` turns it off. SAFERATE turns it off too. */
  readonly rate?: Rate | false;
  /** The most bytes and lines the server has not confirmed yet. `false` turns it off. SAFERATE does not. */
  readonly window?: Window | false;
  /** Rejoin our channels after a reconnect (default true). Never through a Bouncer: it replays them. */
  readonly autoRejoin?: boolean;
  readonly sts?: StsStore;
  readonly clock?: Clock;
  /** Tests and lab scenarios pass their own, to play the server or to change lines on the wire. */
  readonly transport?: Transport;
  readonly timeouts?: Partial<Timeouts>;
  readonly limits?: StreamLimits;
  /** A bug in a listener, or a line honk had to drop. */
  readonly onBug?: (err: unknown, where: string) => void;
  readonly trace?: (t: Trace) => void;
  /** 0..1, for the backoff jitter. */
  readonly random?: () => number;
}

/** A channel join() did not send, and why. */
export interface RefusedJoin {
  readonly name: string;
  /** CHANLIMIT for channels that start with one of `prefixes`. */
  readonly limit: number;
  readonly prefixes: string;
  /** For the user: "You are in 15 channels that start with #, the most this server allows." */
  readonly reason: string;
}

export interface JoinResult {
  /** The JOIN lines sent. */
  readonly lines: readonly string[];
  /** Channels not sent, because the server would refuse them with 405. */
  readonly refused: readonly RefusedJoin[];
}

/** ERROR texts that a retry won't fix (#181). Servers word them freely, so this is a guess. */
const BAN_TEXT = /\b[kgzd]-?lined\b|\bbanned\b|account is disabled/i;

type EventBody = ProtocolEvent extends infer E ? (E extends unknown ? Omit<E, "seq" | "ctx"> : never) : never;

interface Ending {
  readonly why: string;
  readonly fatal?: Fatal;
}

interface Attempt {
  readonly ac: AbortController;
  readonly reg: Registration;
  readonly queue: SendQueue;
  readonly link: Link;
  readonly port: number;
  lastHeard: number;
  pingSentAt: number | undefined;
  /** Cancels the SASL timer. */
  saslTimer: AbortController | undefined;
  account: string | undefined;
  motdDone: boolean;
  /** Waiting for 900 after the NickServ IDENTIFY. */
  identifying: boolean;
  /** The token of the replay fence PING, while a Bouncer replays our channels. */
  fence: string | undefined;
  fenced: boolean;
  restored: string[];
  readySent: boolean;
}

/**
 * Implements Disposable for tests and short scopes: `using session = new Session(...)`
 * inside a test stops it at the end of the block. Never declare a long-lived Session
 * with `using` at the top level of a module: it would be stopped as soon as the module
 * body ends.
 */
export class Session implements Disposable {
  private st: SessionState = { kind: "idle" };
  private readonly subscribers = new Set<(ev: ProtocolEvent) => void>();
  private seq = 0;
  private readonly stream: Stream;
  private readonly requests: Requests;
  private readonly channelState: Channels;
  readonly caps = new Caps();
  readonly isupport = new Isupport();
  private readonly clock: Clock;
  private readonly t: Timeouts;
  /** The controller of the current attempt, or of the wait before the next one. */
  private current: AbortController | undefined;
  private attempt: Attempt | undefined;
  private failures = 0;
  private attempts = 0;
  private fences = 0;
  private lives = 0;
  /** Our nick before the line being handled now. See the "message" event. */
  private nickBefore: string;
  /** Set by an STS upgrade on a host with no stored policy (an IP address). */
  private upgrade: { port: number } | undefined;
  private me: { nick: string; user: string | undefined; host: string | undefined };
  private snap: { key: string; value: Snapshot } | undefined;

  constructor(private readonly o: SessionOptions) {
    this.clock = o.clock ?? systemClock;
    this.t = { ...DEFAULT_TIMEOUTS, ...o.timeouts };
    this.me = { nick: o.nick, user: undefined, host: undefined };
    this.nickBefore = o.nick;
    this.stream = new Stream(
      () => this.clock.now(),
      (e, i) => this.bug(e, `listener on ${i.kind === "line" ? i.msg.command : `batch ${i.batch.type}`}`),
      o.limits ?? DEFAULT_LIMITS,
    );
    this.requests = new Requests(
      (l, lane) => this.write(l, lane),
      this.clock,
      () => this.caps.has("labeled-response") && this.caps.has("batch"),
    );
    this.channelState = new Channels({
      me: () => this.me.nick,
      fold: (s) => this.isupport.fold(s),
      chanmodes: () => this.isupport.get("CHANMODES") ?? "beI,k,l,imnpst",
      prefixModes: () => /^\(([^)]*)\)/.exec(this.isupport.get("PREFIX") ?? "(ov)@+")?.[1] ?? "ov",
      replaying: () => this.attempt?.fence !== undefined,
    });
    // The order matters: replies and channels are done before the manager's event.
    this.stream.listen(this.requests.onIncoming);
    this.stream.listen(this.channelState.onIncoming);
    this.stream.listen((i) => {
      if (i.kind === "batch") return this.emit({ kind: "batch-end", batch: i.batch });
      const replayed = this.channelState.isReplay(i);
      const a = this.attempt;
      if (replayed && a?.fence !== undefined) a.restored.push(i.msg.params[0] ?? "");
      this.emit({
        kind: "message",
        line: i,
        view: view(i.msg),
        history: historyOf(i) !== undefined,
        replayed,
        nickBefore: this.nickBefore,
      });
    });
  }

  // ---- what the manager sees ----

  get state(): SessionState {
    return this.st;
  }

  get nick(): string {
    return this.me.nick;
  }

  /** Our prefix as others see it. Until honk learns it, guesses as long as USERLEN and HOSTLEN allow. */
  get self(): SelfPrefix {
    return {
      nick: this.me.nick,
      user: this.me.user ?? "~".padEnd(Number(this.isupport.get("USERLEN") ?? 10) + 1, "u"),
      host: this.me.host ?? "h".repeat(Number(this.isupport.get("HOSTLEN") ?? 63)),
    };
  }

  /**
   * soju and ZNC keep us in our channels and replay them. ZNC sends no BOUNCER_NETID.
   * ergo offers znc.in/playback and znc.in/self-message too, so only the old caps that
   * only ZNC offers count.
   */
  get isBouncer(): boolean {
    const offered = this.caps.offered;
    return (
      offered.has("soju.im/bouncer-networks") ||
      this.isupport.has("BOUNCER_NETID") ||
      offered.has("znc.in/batch") ||
      offered.has("znc.in/server-time-iso")
    );
  }

  /** The channels we are in on this connection. */
  get channels(): ChannelJoin[] {
    return this.channelState.list();
  }

  get chathistoryLimit(): number | undefined {
    return this.isupport.chathistoryLimit;
  }

  /**
   * The boundary with the manager: every line, closed batch and state change as a typed
   * event, called synchronously, in order, once per event. Returns "unsubscribe".
   */
  subscribe(fn: (ev: ProtocolEvent) => void): () => void {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }

  /** Starts connecting. A manual connect also starts the backoff over. */
  connect(): void {
    this.failures = 0;
    this.current?.abort();
    this.cleanup(new DisconnectedError("reconnecting"));
    this.startAttempt();
  }

  /**
   * Ends the current attempt and tries again after the backoff, as for a dead link.
   * For "the connection looks dead" (a delivery timeout). connect() would also start
   * the backoff over.
   */
  reconnect(why: string): void {
    const ac = this.attempt?.ac;
    if (ac) this.end(ac, why);
  }

  stop(why = "stopped by user"): void {
    const a = this.attempt;
    if (a && !a.ac.signal.aborted && this.st.kind === "registered") a.link.write(formatMessage("QUIT", [why]));
    this.current?.abort();
    this.current = undefined;
    this.cleanup(new DisconnectedError(why));
    this.set({ kind: "stopped", why });
  }

  [Symbol.dispose](): void {
    if (this.st.kind !== "stopped" && this.st.kind !== "idle") this.stop("disposed");
  }

  /**
   * One command. Returns false when not registered: nothing is sent then. Throws
   * InvalidLineError for a line over 510 bytes without its tags, which a server would
   * refuse (ergo, 417) or cut (InspIRCd, Solanum).
   */
  send(command: string, params: readonly string[] = [], o: { tags?: Tags; lane?: Lane } = {}): boolean {
    const body = formatMessage(command, params);
    if (byteLength(body) > MAX_SEND_BYTES) {
      throw new InvalidLineError(`${command} line of ${byteLength(body)} bytes; the most is ${MAX_SEND_BYTES}`);
    }
    if (this.st.kind !== "registered") return false;
    this.write(o.tags ? formatMessage(command, params, o.tags) : body, o.lane ?? "user");
    return true;
  }

  /**
   * /raw: the user's text as one line, as typed. Only CR, LF and NUL are refused
   * (InvalidLineError), and a line over 510 bytes without its tags. Returns false when
   * not registered.
   */
  sendRaw(line: string): boolean {
    if (/[\r\n\0]/.test(line)) throw new InvalidLineError("a raw line has CR, LF or NUL");
    const body = line.startsWith("@") ? line.slice(line.indexOf(" ") + 1) : line;
    if (byteLength(body) > MAX_SEND_BYTES) {
      throw new InvalidLineError(`raw line of ${byteLength(body)} bytes; the most is ${MAX_SEND_BYTES}`);
    }
    if (this.st.kind !== "registered") return false;
    this.write(line, "user");
    return true;
  }

  /**
   * PRIVMSG or NOTICE, split to fit; /me as CTCP ACTION. Returns the parts sent: none
   * when not registered.
   */
  say(target: string, text: string, o: { action?: boolean; notice?: boolean } = {}): string[] {
    if (this.st.kind !== "registered") return [];
    const cmd = o.notice ? "NOTICE" : "PRIVMSG";
    const budget = textBudget(this.self, cmd, target);
    const parts = o.action ? splitAction(text, budget) : splitText(text, budget);
    for (const p of parts) this.send(cmd, [target, p]);
    return parts;
  }

  /**
   * JOIN lines of at most 510 bytes and TARGMAX JOIN channels. A channel past CHANLIMIT
   * is not sent: the server would refuse it with 405, and UnrealIRCd drops the rest of
   * that JOIN line too. When not registered nothing is sent, and both lists are empty.
   *
   *   CHANLIMIT=#:2, in #a already
   *   join([{ name: "#b" }, { name: "#c" }])
   *   -> { lines: ["JOIN #b"], refused: [{ name: "#c", limit: 2, ... }] }
   */
  join(channels: readonly ChannelJoin[]): JoinResult {
    if (this.st.kind !== "registered") return { lines: [], refused: [] };
    const sending: ChannelJoin[] = [];
    const refused: RefusedJoin[] = [];
    const counts = new Map<string, number>();
    for (const c of channels) {
      const cap = this.channelState.has(c.name) ? undefined : this.isupport.chanlimit(c.name.charAt(0));
      if (cap && Number.isFinite(cap.limit)) {
        const n = counts.get(cap.prefixes) ?? this.channelState.countWith(cap.prefixes);
        if (n >= cap.limit) {
          const kinds = [...cap.prefixes].join(" or ");
          const reason = `You are in ${n} channels that start with ${kinds}, the most this server allows.`;
          refused.push({ name: c.name, limit: cap.limit, prefixes: cap.prefixes, reason });
          continue;
        }
        counts.set(cap.prefixes, n + 1);
      }
      if (c.key !== undefined) this.channelState.expectKey(c.name, c.key);
      sending.push(c);
    }
    const lines = packJoin(sending, { targmax: this.isupport.targmax("JOIN") });
    for (const l of lines) this.write(l, "user");
    return { lines, refused };
  }

  /**
   * draft/read-marker. With a time, moves your read marker for `target` there:
   * "MARKREAD #honk timestamp=2026-11-27T09:02:41.008Z". Without one, asks the server
   * for it ("MARKREAD bob"); the answer is a "markread" view. False when the cap is off
   * or honk is not registered.
   */
  markRead(target: string, time?: number): boolean {
    if (!this.caps.has(READ_MARKER_CAP)) return false;
    return this.send("MARKREAD", time === undefined ? [target] : [target, timestampParam(time)], {
      lane: "background",
    });
  }

  request(command: string, params: readonly string[], o?: RequestOptions): Promise<Reply> {
    if (this.st.kind !== "registered") return Promise.reject(new DisconnectedError("not registered"));
    return this.requests.request(command, params, o);
  }

  // ---- events ----

  /** The state an event needs, as it is now. The same object while nothing changes. */
  private snapshot(): Snapshot {
    const network = this.isupport.get("NETWORK");
    const casemapping = this.isupport.casemapping;
    const isBouncer = this.isBouncer;
    const key = `${this.me.nick}\0${casemapping}\0${network}\0${isBouncer}`;
    if (this.snap?.key !== key) {
      const value: Snapshot = Object.freeze({
        nick: this.me.nick,
        casemapping,
        network,
        isBouncer,
        fold: (name: string) => nameKey(name, casemapping),
      });
      this.snap = { key, value };
    }
    return this.snap.value;
  }

  private emit(body: EventBody): void {
    const ev: ProtocolEvent = { ...body, seq: ++this.seq, ctx: this.snapshot() };
    for (const fn of this.subscribers) {
      try {
        fn(ev);
      } catch (e) {
        this.bug(e, `subscriber on ${ev.kind}`);
      }
    }
  }

  private set(s: SessionState): void {
    this.st = s;
    this.trace({ kind: "note", text: `state ${describeState(s)}` });
    this.emit({ kind: "state", state: s });
    if (s.kind === "registered") this.emit({ kind: "registered", nick: s.nick, caps: new Set(this.caps.enabled) });
  }

  // ---- one attempt ----

  private get authMethod(): AuthMethod | undefined {
    return this.o.authMethod ?? (this.o.password ? "sasl" : undefined);
  }

  /** The account for SASL PLAIN and NickServ: the username, as honk uses it today. */
  private get account(): string {
    return this.o.username ?? this.o.nick;
  }

  private mechanism(): Mechanism | undefined {
    const method = this.authMethod;
    if (method === "saslExternal") return external();
    if (method === "sasl" && this.o.password !== undefined) return plain(this.account, this.o.password);
    return undefined;
  }

  private target(): Target {
    const policy = this.o.sts?.get(this.o.host, this.clock.now());
    const up = policy ?? this.upgrade;
    const base = {
      host: this.o.host,
      ...(this.o.ca ? { ca: this.o.ca } : {}),
      ...(this.o.cert ? { cert: this.o.cert, key: this.o.key } : {}),
    };
    if (up && !this.o.tls) return { ...base, tls: true, port: up.port };
    return { ...base, tls: this.o.tls, port: this.o.port };
  }

  private startAttempt(): void {
    const ac = new AbortController();
    this.current = ac;
    void this.run(++this.attempts, ac);
  }

  private async run(n: number, ac: AbortController): Promise<void> {
    const signal = ac.signal;
    const target = this.target();
    this.set({ kind: "connecting", attempt: n, host: target.host, port: target.port, tls: target.tls });
    let link: Link;
    try {
      // The signal given to open() owns the socket for its whole life. So the connect
      // timeout gets its own controller, and `connected` cancels the timer.
      const timeout = new AbortController();
      const connected = new AbortController();
      after(
        this.clock,
        this.t.connect,
        () => timeout.abort(new Error(`connect timed out after ${this.t.connect / 1000} s`)),
        AbortSignal.any([signal, connected.signal]),
      );
      try {
        link = await (this.o.transport ?? tcpTransport).open(target, AbortSignal.any([signal, timeout.signal]));
      } finally {
        connected.abort();
      }
    } catch (e) {
      const text = e instanceof Error ? e.message : String(e);
      const code = errorCode(e);
      // Only a certificate error is fatal, with or without STS. ENOTFOUND, ECONNREFUSED
      // and timeouts back off; with an STS policy the next try is TLS again, never plain.
      if (target.tls && isCertError(e)) return this.end(ac, text, { code: "tls-failed", text }, undefined, code);
      return this.end(ac, text, undefined, undefined, code);
    }
    try {
      if (signal.aborted) return;
      signal.addEventListener("abort", () => link.close(), { once: true });
      await this.readLoop(n, ac, link, target);
    } finally {
      link.close();
    }
  }

  private async readLoop(n: number, ac: AbortController, link: Link, target: Target): Promise<void> {
    const signal = ac.signal;
    const sasl = this.mechanism();
    const reg = new Registration({
      nick: this.o.nick,
      username: this.o.username ?? this.o.nick,
      realname: this.o.realname ?? this.o.nick,
      tls: target.tls,
      wanted: this.o.caps ?? DEFAULT_CAPS,
      ...(this.o.serverPassword !== undefined ? { serverPassword: this.o.serverPassword } : {}),
      ...(sasl ? { sasl } : {}),
    });
    const rate = this.o.rate === false ? undefined : (this.o.rate ?? DEFAULT_RATE);
    const window = this.o.window === false ? undefined : (this.o.window ?? DEFAULT_WINDOW);
    const queue = new SendQueue(
      (l, lane) => {
        this.trace({ kind: "out", text: this.redact(l, sasl) });
        link.write(l);
        this.requests.sent(l);
        if (lane !== "immediate") this.emit({ kind: "sent", line: l, lane });
      },
      this.clock,
      signal,
      rate,
      window,
    );
    const a: Attempt = {
      ac,
      reg,
      queue,
      link,
      port: target.port,
      lastHeard: this.clock.now(),
      pingSentAt: undefined,
      saslTimer: undefined,
      account: undefined,
      motdDone: false,
      identifying: false,
      fence: undefined,
      fenced: false,
      restored: [],
      readySent: false,
    };
    this.attempt = a;
    this.caps.reset();
    this.isupport.clear();
    this.channelState.newConnection();
    this.me = { nick: this.o.nick, user: undefined, host: undefined };
    this.set({ kind: "registering", attempt: n });
    after(this.clock, this.t.register, () => {
      if (!reg.done) this.end(ac, `no welcome after ${this.t.register / 1000} s`);
    }, signal);
    this.tick(a);
    for (const out of reg.start()) this.onReg(a, out);

    const framer = new LineFramer();
    try {
      for await (const chunk of link.chunks()) {
        if (signal.aborted) break;
        a.lastHeard = this.clock.now();
        a.pingSentAt = undefined;
        for (const ev of framer.push(chunk)) {
          if (ev.kind === "too-long") {
            this.trace({ kind: "note", text: `dropped a line of ${ev.bytes} bytes` });
            this.emit({ kind: "too-long", bytes: ev.bytes });
            continue;
          }
          const { text, encoding } = decodeLine(ev.bytes);
          this.trace({ kind: "in", text: this.redact(text, sasl), encoding });
          const msg = parseMessage(text);
          if (msg) this.onLine(a, msg, encoding);
          if (signal.aborted) break;
        }
      }
      this.end(ac, "connection closed by the server");
    } catch (e) {
      this.end(ac, e instanceof Error ? e.message : String(e), undefined, undefined, errorCode(e));
    }
  }

  /** Every 5 s: PING after silence, dead after no answer, idle batches closed. */
  private tick(a: Attempt): void {
    after(this.clock, 5_000, () => {
      const now = this.clock.now();
      this.stream.sweep();
      if (a.reg.done) {
        if (a.pingSentAt === undefined && now - a.lastHeard >= this.t.pingAfter) {
          a.pingSentAt = now;
          a.queue.push(`PING :honk-live-${++this.lives}`, "immediate");
        } else if (a.pingSentAt !== undefined && now - a.pingSentAt >= this.t.pongWait) {
          const waited = Math.round((now - a.pingSentAt) / 1000);
          const silent = Math.round((now - a.lastHeard) / 1000);
          return this.end(a.ac, `ping timeout: no reply ${waited} s after our PING, ${silent} s of silence`);
        }
      }
      this.tick(a);
    }, a.ac.signal);
  }

  /**
   * One line from the server. Protocol state first, then the listeners, then the end
   * of the attempt if the line ends it. So the manager sees ISUPPORT already applied
   * for a 005, and still gets a 465 or ERROR line before the state turns "stopped".
   */
  private onLine(a: Attempt, m: Message, encoding: Encoding): void {
    let end: Ending | undefined;
    this.nickBefore = this.me.nick;
    const welcomed = a.reg.done; // the first 001 belongs to registration
    if (!a.reg.done) {
      for (const out of a.reg.handle(m)) end ??= this.onReg(a, out);
      if (!end) this.watchSasl(a, m);
    } else if (m.command === "PING") {
      a.queue.push(pong(m), "immediate");
    }
    if (welcomed) end ??= this.afterWelcome(a, m);
    if (m.command === "ERROR") {
      const text = m.params[0] ?? "";
      end ??= BAN_TEXT.test(text)
        ? { why: `server said: ${text}`, fatal: { code: "banned", text } }
        : { why: `server said: ${text}` };
    }
    this.stream.receive(m, encoding);
    if (end) this.end(a.ac, end.why, end.fatal);
    else this.checkReady(a);
  }

  /**
   * The SASL timeout: no answer for `timeouts.sasl` while SASL is going on ends the
   * attempt with a reason, and the backoff retries. Each AUTHENTICATE from the server
   * starts the wait over.
   */
  private watchSasl(a: Attempt, m: Message): void {
    if (!a.reg.saslWaiting) {
      a.saslTimer?.abort();
      a.saslTimer = undefined;
      return;
    }
    if (a.saslTimer && m.command !== "AUTHENTICATE") return;
    a.saslTimer?.abort();
    const timer = new AbortController();
    a.saslTimer = timer;
    const secs = this.t.sasl / 1000;
    after(this.clock, this.t.sasl, () => {
      if (a.reg.saslWaiting) this.end(a.ac, `SASL: the server's services did not answer in ${secs} s`);
    }, AbortSignal.any([a.ac.signal, timer.signal]));
  }

  /** Handles one registration output. Returns how the attempt must end, if it must. */
  private onReg(a: Attempt, out: RegOut): Ending | undefined {
    switch (out.kind) {
      case "send":
        a.queue.push(out.line, "immediate");
        return undefined;
      case "nick-retry":
        this.trace({ kind: "note", text: `nick ${out.tried} refused (${out.numeric}), trying ${out.next}` });
        this.me.nick = out.next;
        this.emit({ kind: "nick-retry", tried: out.tried, next: out.next, numeric: out.numeric });
        return undefined;
      case "sts-upgrade":
        this.upgrade = { port: out.port };
        this.end(a.ac, `STS: moving to TLS on port ${out.port}`, undefined, 0);
        return undefined;
      case "sts-policy":
        this.o.sts?.set(this.o.host, {
          port: a.port,
          duration: out.duration,
          expiresAt: this.clock.now() + out.duration * 1000,
        });
        return undefined;
      case "registered":
        for (const [k, v] of out.offered) this.caps.offered.set(k, v);
        for (const k of out.enabled) this.caps.enabled.add(k);
        this.me.nick = out.nick;
        a.account = out.account;
        this.set({ kind: "registered", nick: out.nick, since: this.clock.now() });
        after(this.clock, this.t.stable, () => (this.failures = 0), a.ac.signal);
        this.identify(a);
        if (this.isBouncer) this.startFence(a);
        return undefined;
      case "retry":
        return { why: out.why };
      case "fatal":
        return { why: out.reason.code, fatal: out.reason };
    }
  }

  /**
   * The NickServ method: IDENTIFY after 001, never before (#152; four lab servers
   * answer 451 before it). `ready` waits for 900, for at most `timeouts.identify`.
   */
  private identify(a: Attempt): void {
    if (this.authMethod !== "NickServ" || this.o.password === undefined) return;
    a.identifying = true;
    a.queue.push(formatMessage("PRIVMSG", ["NickServ", `IDENTIFY ${this.account} ${this.o.password}`]), "immediate");
    after(this.clock, this.t.identify, () => {
      if (!a.identifying) return;
      a.identifying = false;
      this.trace({ kind: "note", text: `NickServ: no 900 in ${this.t.identify / 1000} s` });
      this.checkReady(a);
    }, a.ac.signal);
  }

  /**
   * A Bouncer replays our channels right after registration (soju does it before it
   * reads anything from us). A PING sent now gets its PONG after the last replayed
   * JOIN, so every JOIN of ours before that PONG is a replay (#51).
   */
  private startFence(a: Attempt): void {
    if (a.fenced) return;
    a.fenced = true;
    const token = `honk-replay-${++this.fences}`;
    a.fence = token;
    a.restored = [];
    a.queue.push(`PING :${token}`, "immediate");
    after(this.clock, this.t.replay, () => {
      if (a.fence !== token) return;
      a.fence = undefined;
      this.trace({ kind: "note", text: `no PONG for the replay fence in ${this.t.replay / 1000} s` });
      this.checkReady(a);
    }, a.ac.signal);
  }

  /** Emits `ready` once all of it is over: the MOTD, the NickServ wait, a Bouncer's replay. */
  private checkReady(a: Attempt): void {
    if (a.ac.signal.aborted || a.readySent || !a.reg.done || !a.motdDone) return;
    if (a.identifying || a.fence !== undefined) return;
    a.readySent = true;
    this.emit({ kind: "ready", isupport: new Map(this.isupport.entries()), account: a.account, restored: [...a.restored] });
  }

  private afterWelcome(a: Attempt, m: Message): Ending | undefined {
    // History never changes live state: ergo's event-playback replays our old NICK and JOIN.
    if (this.stream.inHistory(m)) return undefined;
    const from = m.source === undefined ? undefined : parseSource(m.source);
    const mine = from !== undefined && this.isupport.fold(from.name) === this.isupport.fold(this.me.nick);
    switch (m.command) {
      case "005":
        this.isupport.apply(m.params);
        if (this.isupport.safeRate) a.queue.setRate(undefined);
        return undefined;
      case "CAP": {
        const sub = (m.params[1] ?? "").toUpperCase();
        const list = m.params.at(-1) ?? "";
        if (sub === "NEW") {
          const wanted = this.o.caps ?? DEFAULT_CAPS;
          const want = this.caps.added(list).filter((c) => wanted.includes(c) && !this.caps.has(c));
          if (want.length > 0) a.queue.push(`CAP REQ :${want.join(" ")}`, "immediate");
        } else if (sub === "DEL") this.caps.removed(list);
        else if (sub === "ACK") this.caps.acked(list);
        return undefined;
      }
      case "001":
        // A second 001 on the same link: ZNC's upstream reconnected. ISUPPORT starts
        // over; the CAP DEL and NEW lines around it already fixed the caps.
        this.trace({ kind: "note", text: "second 001 on this link: the network behind the Bouncer reconnected" });
        this.isupport.clear();
        a.motdDone = false;
        a.readySent = false;
        a.fenced = false;
        this.me.nick = m.params[0] ?? this.me.nick;
        this.set({ kind: "registered", nick: this.me.nick, since: this.clock.now() });
        if (this.isBouncer) this.startFence(a);
        return undefined;
      case "PONG": {
        const token = m.params.at(-1) ?? "";
        const w = /^honk-w(\d+)$/.exec(token);
        if (w) a.queue.ack(Number(w[1]));
        if (token === a.fence) a.fence = undefined;
        return undefined;
      }
      case "900": // logged in: after SASL (soju sends it after 001), or after NickServ IDENTIFY
        a.account = m.params[2] ?? a.account;
        a.identifying = false;
        return undefined;
      case "NICK":
        if (mine) this.me.nick = m.params[0] ?? this.me.nick;
        return undefined;
      case "JOIN":
        if (mine && from.user && from.host) this.me = { ...this.me, user: from.user, host: from.host };
        return undefined;
      case "CHGHOST":
        if (mine) this.me = { ...this.me, user: m.params[0], host: m.params[1] };
        return undefined;
      case "396": {
        // RPL_HOSTHIDDEN: "<me> <host> :is now your displayed host", the host maybe as user@host.
        const host = m.params[1];
        if (host) this.me = { ...this.me, host: host.slice(host.indexOf("@") + 1) };
        return undefined;
      }
      case "465": {
        // A K-line while connected: 465, then an ERROR that may not say "banned" (Solanum).
        const text = m.params.at(-1) ?? "";
        return { why: `banned: ${text}`, fatal: { code: "banned", text } };
      }
      case "376":
      case "422":
        if (a.motdDone) return undefined;
        a.motdDone = true;
        this.afterMotd(a);
        return undefined;
      default:
        return undefined;
    }
  }

  private afterMotd(a: Attempt): void {
    if (this.isBouncer) {
      // BOUNCER_NETID came only in 005, after 001.
      this.startFence(a);
      this.trace({ kind: "note", text: "Bouncer: no rejoin, it replays our channels" });
      return;
    }
    if (this.o.autoRejoin === false) return;
    const list = this.channelState.toRejoin();
    if (list.length === 0) return;
    this.trace({ kind: "note", text: `rejoining ${list.length} channels` });
    for (const l of packJoin(list, { targmax: this.isupport.targmax("JOIN") })) a.queue.push(l, "user");
  }

  /** Ends attempt `ac` once. Later calls for the same attempt do nothing. */
  private end(ac: AbortController, why: string, fatal?: Fatal, delay?: number, code?: string): void {
    if (ac.signal.aborted || ac !== this.current) return;
    ac.abort(new DisconnectedError(why));
    this.cleanup(new DisconnectedError(why));
    if (fatal) return this.set({ kind: "stopped", why, fatal, ...(code ? { code } : {}) });
    const ms = delay ?? this.backoff(++this.failures);
    const wait = new AbortController();
    this.current = wait;
    this.set({ kind: "waiting", attempt: this.attempts + 1, retryAt: this.clock.now() + ms, why, ...(code ? { code } : {}) });
    this.trace({ kind: "note", text: `next attempt in ${(ms / 1000).toFixed(1)} s` });
    after(this.clock, ms, () => this.startAttempt(), wait.signal);
  }

  private cleanup(err: Error): void {
    const dropped = this.attempt?.queue.clear() ?? 0;
    if (dropped > 0) this.trace({ kind: "note", text: `${dropped} queued lines dropped` });
    this.attempt = undefined;
    this.requests.rejectAll(err);
    this.stream.reset();
  }

  /** 2 s x 2^(n-1), at most 60 s, +-25%. */
  private backoff(n: number): number {
    const base = Math.min(60_000, 2_000 * 2 ** (n - 1));
    return Math.round(base * (0.75 + 0.5 * (this.o.random ?? Math.random)()));
  }

  private write(line: string, lane: Lane): void {
    this.attempt?.queue.push(line, lane);
  }

  /**
   * A line for the trace, sent or received (an echo), with passwords hidden: PASS,
   * OPER, NickServ IDENTIFY (all after our account name: a password may have spaces)
   * and the SASL payload.
   *
   *   PRIVMSG NickServ :IDENTIFY goose correct horse  ->  PRIVMSG NickServ :IDENTIFY goose <hidden>
   */
  private redact(line: string, sasl: Mechanism | undefined): string {
    const prefix = /^(@\S+ )?(:\S+ )?/.exec(line)?.[0] ?? "";
    const body = line.slice(prefix.length);
    const hide = (kept: string) => `${prefix}${kept}<hidden>`;
    if (/^PASS /i.test(body)) return hide(body.slice(0, 5));
    const oper = /^OPER \S+ /i.exec(body);
    if (oper) return hide(oper[0]);
    const identify = /^(?:PRIVMSG NickServ :|NS |NICKSERV )IDENTIFY /i.exec(body);
    if (identify) {
      const rest = body.slice(identify[0].length);
      return hide(identify[0] + (rest.startsWith(`${this.account} `) ? `${this.account} ` : ""));
    }
    const auth = /^AUTHENTICATE (\S+)$/.exec(body)?.[1];
    if (auth !== undefined && auth !== "+" && auth !== sasl?.name) return hide("AUTHENTICATE ");
    return line;
  }

  private trace(t: Trace): void {
    this.o.trace?.(t);
  }

  private bug(err: unknown, where: string): void {
    if (this.o.onBug) this.o.onBug(err, where);
    else console.error(`honk protocol bug in ${where}:`, err);
  }
}

/** The `code` of a socket or TLS error ("ECONNREFUSED", "CERT_HAS_EXPIRED"), if it has one. */
function errorCode(e: unknown): string | undefined {
  if (!e || typeof e !== "object" || !("code" in e)) return undefined;
  return typeof e.code === "string" ? e.code : undefined;
}

export function describeState(s: SessionState): string {
  switch (s.kind) {
    case "idle":
      return "idle";
    case "connecting":
      return `connecting #${s.attempt} ${s.host}:${s.port}${s.tls ? " tls" : ""}`;
    case "registering":
      return `registering #${s.attempt}`;
    case "registered":
      return `registered as ${s.nick}`;
    case "waiting":
      return `waiting before #${s.attempt} (${s.why})`;
    case "stopped":
      return `stopped (${s.why})${s.fatal ? " fatal " + JSON.stringify(s.fatal) : ""}`;
  }
}

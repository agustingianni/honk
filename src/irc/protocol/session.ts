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
import { nameKey } from "./casemapping.ts";
import { Channels, type RefusedJoin } from "./channels.ts";
import type { IdentifySkipped, ProtocolEvent, Snapshot } from "./events.ts";
import { decodeLine, LineFramer, type Encoding } from "./framer.ts";
import { Caps, Isupport } from "./isupport.ts";
import {
  formatMessage,
  InvalidLineError,
  nickOf,
  parseMessage,
  parseSource,
  timestampParam,
  type Message,
  type Param,
  type Params,
  type Tags,
} from "./message.ts";
import { MULTILINE_BATCH } from "./history.ts";
import { multilineLimits, type MultilineLimits } from "./multiline.ts";
import { redact } from "./redact.ts";
import { ACCOUNT_REGISTRATION_CAP, PRE_AWAY_CAP, READ_MARKER_CAP, pong, Registration, stsOut, type Fatal, type RegOut } from "./registration.ts";
import { DisconnectedError, Requests, type Reply, type RequestOptions } from "./requests.ts";
import { deriveKey, external, plain, scram, type AuthMethod, type KeyRequest, type Mechanism } from "./sasl.ts";
import { DEFAULT_RATE, DEFAULT_WINDOW, isMarker, SendQueue, type Lane, type Rate, type Window } from "./sendQueue.ts";
import {
  byteLength,
  cutText,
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
import { isPinnable, parseFingerprint } from "./certErrors.ts";
import { MadeUpUserRefused, PROXY_CLOSED_SILENTLY, type ProxyServer } from "./socks5.ts";
import { certNames, ConnectTimeoutError, errorCode, isCertError, isReset, mayBePlainText, ProxyCertRejected, sentFingerprint, tcpTransport, type Link, type Target, type Transport } from "./transport.ts";
import { view } from "./view.ts";
import { sayError } from "../../safeText.ts";
import { isPrivateAddress } from "../../net/localAddress.ts";

/** A Bouncer honk can tell from its caps and 005 lines (see Session.bouncer). */
export type Bouncer = "soju" | "ZNC";

export type SessionState =
  | { readonly kind: "idle" }
  | {
      readonly kind: "connecting";
      readonly attempt: number;
      readonly host: string;
      readonly port: number;
      readonly tls: boolean;
      /** TLS only because a stored STS policy asks for it: the config says no TLS (#158). */
      readonly tlsFromSts: boolean;
    }
  | {
      readonly kind: "registering";
      readonly attempt: number;
      /** A password goes out in plain text on this attempt: allowPlaintextPassword lets it (#153). */
      readonly plaintextPassword: boolean;
    }
  | { readonly kind: "registered"; readonly nick: string; readonly since: number }
  | {
      readonly kind: "waiting";
      readonly attempt: number;
      readonly retryAt: number;
      readonly why: string;
      /** Failed attempts in a row, this one included: 1 for the first retry. Starts over after a stable connection. */
      readonly failures: number;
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
  /** The first wait before a reconnect, before jitter. Each failure in a row doubles it. */
  readonly backoff: number;
  /** No answer during SASL this long: the services are hung. Solanum closes the link after 38 s with no reason. */
  readonly sasl: number;
  /** The NickServ method: the longest wait for 900 before `ready`. A wrong password gets only a NOTICE. */
  readonly identify: number;
  /** The longest wait for the PONG that ends a Bouncer's replay. */
  readonly replay: number;
  /** How often the lag probe goes, while registered. */
  readonly lag: number;
}

/**
 * How long a probe may take: the plain-text probe after a failed TLS hello, or the
 * connection that reads a rejected certificate's fingerprint.
 */
const PROBE_MS = 5_000;
/** The longest first line the probe reads: an IRC line is at most 512 bytes. */
const PLAIN_PROBE_BYTES = 512;
/**
 * How long the read loop works through a burst of lines before it lets keys and frames
 * run (#198). 20,000 lines in one write took about 1 s with no break.
 */
const READ_SLICE_MS = 8;

/**
 * Splits the reading of a burst of lines into slices of READ_SLICE_MS, with a pause
 * between them that lets keys and frames run (#198). The next chunk of a burst is
 * often waiting already, and reading it lets nothing else run, so a slice goes on
 * across chunks; only a wait for the socket starts a new one. A wait is known by a
 * setImmediate that ran, not by time: a render between two chunks takes time too.
 *
 *   for await (const chunk of burst.chunks(link.chunks())) {
 *     for (const line of lines(chunk)) { ...; if (burst.due()) await burst.pause(); }
 *   }
 *
 * `onBurst(true)` runs at the first pause, and `onBurst(false)` once a chunk ends and
 * no next one is waiting, or the chunks end.
 */
export class ReadBurst {
  private sliceStart = 0;
  /** True once other work ran after the last chunk. */
  private waited = true;
  private reading = false;

  constructor(
    private readonly onBurst: (reading: boolean) => void,
    private readonly now: () => number,
    private readonly onBug: (err: unknown) => void = () => {},
  ) {}

  /** The chunks of `source`, read in slices. */
  async *chunks<T>(source: AsyncIterable<T>): AsyncGenerator<T> {
    try {
      for await (const chunk of source) {
        if (this.waited) this.sliceStart = this.now();
        this.waited = false;
        yield chunk;
        // Runs only when no next chunk was waiting: then the burst is over.
        setImmediate(() => {
          this.waited = true;
          this.stop();
        });
      }
    } finally {
      this.stop();
    }
  }

  /** True when this slice has run long enough. */
  due(): boolean {
    return this.now() - this.sliceStart > READ_SLICE_MS;
  }

  /** Lets keys and frames run, then starts a new slice. */
  async pause(): Promise<void> {
    if (!this.reading) {
      this.reading = true;
      this.report(true);
    }
    await new Promise((resolve) => setImmediate(resolve));
    this.sliceStart = this.now();
  }

  private stop(): void {
    if (!this.reading) return;
    this.reading = false;
    this.report(false);
  }

  private report(reading: boolean): void {
    try {
      this.onBurst(reading);
    } catch (e) {
      this.onBug(e);
    }
  }
}

/**
 * A first line that only a plain-text IRC listener sends: a NOTICE, a CAP reply, a PING,
 * or a numeric from a server. Not ERROR (a TLS-only port may say "use TLS" with it),
 * and not "220 mail.example.org ESMTP" (a numeric with no source).
 */
function isPlainIrcGreeting(msg: Message | undefined): boolean {
  if (!msg) return false;
  if (["NOTICE", "CAP", "PING"].includes(msg.command)) return true;
  return /^\d{3}$/.test(msg.command) && msg.source !== undefined;
}

/**
 * How often a TLS link writes its STS policy again while it is up, or each half of its
 * duration if that is shorter. The close does it
 * too, but a crash skips the close: without this, a policy shorter than the session
 * would be expired at the next start, and honk would connect without TLS.
 */
const STS_REFRESH_MS = 3_600_000;

/** The least time between two writes of an unchanged policy: a server can't make honk write all the time. */
const STS_MIN_WRITE_MS = 60_000;

/**
 * How long a link must stay open, with lines but no CAP reply, to count as a server
 * that ignores CAP. ircd 2.11 keeps it 90 s; a quick drop is something else. On a held
 * link, the second such attempt in a row stops honk. On a link with a server password
 * that may go out, the next attempt sends PASS without waiting for CAP LS (#514).
 */
const IGNORED_CAP_MS = 30_000;

/** Half the duration, between STS_MIN_WRITE_MS and an hour. */
const stsRefreshMs = (duration: number): number => Math.max(STS_MIN_WRITE_MS, Math.min(STS_REFRESH_MS, duration * 500));

/**
 * The connect timeout through a proxy (#377): the SOCKS or CONNECT handshake, the proxy's own
 * connection, and TLS. Tor can take 10 to 60 s to reach an onion it has no descriptor
 * for, and an attempt cut off at 15 s starts over the next time.
 */
export const PROXY_CONNECT_MS = 60_000;

export const DEFAULT_TIMEOUTS: Timeouts = {
  connect: 15_000,
  register: 60_000,
  pingAfter: 60_000,
  pongWait: 30_000,
  stable: 60_000,
  backoff: 2_000,
  sasl: 20_000,
  identify: 10_000,
  replay: 30_000,
  lag: 30_000,
};

/**
 * The caps honk asks for when offered. Never "all": ergo drops a client that asks for
 * ergo.chat/nope. The layer can take one more that honk does not handle yet; add it
 * when it does: "soju.im/bouncer-networks" (one Server per network). A Bouncer is
 * still detected without it, from the offered caps. With "draft/multiline" and
 * "batch", a paste goes out in draft/multiline batches (#178; see multiline).
 */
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
  "draft/channel-rename",
  "draft/chathistory",
  "draft/event-playback",
  "draft/message-redaction",
  "draft/multiline",
  PRE_AWAY_CAP,
  READ_MARKER_CAP,
  ACCOUNT_REGISTRATION_CAP,
];

// The PING tokens the layer uses and owns. A PONG with one of them is the layer's.
// Others, such as delivery.ts's "honk-<n>", are left to the app (src/irc/outbox.ts).
//
//   honk-live-<n>     liveness, after 60 s of silence
//   honk-lag-<n>      the lag probe, every 30 s while registered (#367)
//   honk-w<n>         a window marker (sendQueue.ts)
//   honk-replay-<n>   the fence after a Bouncer's replay (#51)

export interface SessionOptions {
  readonly host: string;
  readonly port: number;
  readonly tls: boolean;
  /** An extra CA (PEM). */
  readonly ca?: string;
  /** The SHA-256 fingerprint of the server's certificate, "6C:BA:...": see Target. */
  readonly fingerprint?: string;
  /** The name for SNI and the certificate check, when it is not `host`: see Target (#489). */
  readonly servername?: string;
  /** A client certificate and key (PEM), for saslExternal. */
  readonly cert?: string;
  readonly key?: string;
  /** The SOCKS5 or HTTP proxy every connection goes through, probes too (#377, #516). See socks5.ts. */
  readonly proxy?: ProxyServer;
  readonly nick: string;
  /** Nicks to try at login, in order, when `nick` is refused, before honk makes one up (#364). Read at each connect. */
  readonly altNicks?: () => readonly string[] | undefined;
  /** Also the account name for SASL PLAIN and NickServ. Default: the nick. */
  readonly username?: string;
  readonly realname?: string;
  /** The account password, used as `authMethod` says. Same names as honk's config. */
  readonly password?: string;
  /**
   * Reads `password` at the start of each attempt, such as from a password manager
   * (#429). A throw stops the Session with the fatal "password-command": its message is
   * what the user sees, so it must never hold the password.
   */
  readonly readPassword?: (signal: AbortSignal) => Promise<string>;
  /** PASS, sent before NICK. */
  readonly serverPassword?: string;
  /** The same as readPassword, for `serverPassword`. */
  readonly readServerPassword?: (signal: AbortSignal) => Promise<string>;
  /** Default: "sasl" when there is a password. */
  readonly authMethod?: AuthMethod;
  /**
   * Send a password over a connection without TLS to a public address. Without it,
   * such an attempt stops before it sends anything (#153). See isPrivateAddress (src/net/localAddress.ts).
   */
  readonly allowPlaintextPassword?: boolean;
  readonly caps?: readonly string[];
  /**
   * Your away text, read at each connect. With draft/pre-away it goes out before
   * CAP END (see awaySentEarly); without the cap, the app sends AWAY after registration.
   */
  readonly away?: () => string | undefined;
  /** Token bucket for the user and background lanes. `false` turns it off. SAFERATE turns it off too. */
  readonly rate?: Rate | false;
  /** The most bytes and lines the server has not confirmed yet. `false` turns it off. SAFERATE does not. */
  readonly window?: Window | false;
  /** How long the next batch of a paste waits after the PONG (BATCH_PAUSE_MS). Tests pass a shorter one. */
  readonly batchPauseMs?: number;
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
  /**
   * True when the read loop pauses in a burst of lines to let keys and frames run, and
   * false once the burst is read. Between the two, more lines are waiting (#198).
   */
  readonly onReadBurst?: (reading: boolean) => void;
  readonly trace?: (t: Trace) => void;
  /** 0..1, for the backoff jitter. */
  readonly random?: () => number;
}

export interface JoinResult {
  /** The JOIN lines sent. */
  readonly lines: readonly string[];
  /** Channels not sent, because the server would refuse them with 405. */
  readonly refused: readonly RefusedJoin[];
}

/** Why an attempt ended when the server refused a password honk kept from passwordCommand (#429). */
export const PASSWORD_READ_AGAIN = "the server refused the password, so honk runs the password command again";

/** The mechanisms of "authMethod": "sasl", best first. */
function saslMethod(account: string, password: string): Mechanism[] {
  return [scram(account, password, { hash: "SHA-512" }), scram(account, password), plain(account, password)];
}

/**
 * The numerics of a WHOIS reply: the ones RFC 2812 lists, plus 276, 307, 310, 320, 330,
 * 335, 338, 378, 379 and 671 that servers add. 401 for no such nick, 318 at the end.
 */
const WHOIS_REPLIES = new Set([
  "276", "301", "307", "310", "311", "312", "313", "317", "318", "319",
  "320", "330", "335", "338", "378", "379", "401", "671",
]);
/** ERROR texts that a retry won't fix (#181). Servers word them freely, so this is a guess. */
const BAN_TEXT = /\b[kgzd]-?lined\b|\bbanned\b|account is disabled/i;

type EventBody = ProtocolEvent extends infer E ? (E extends unknown ? Omit<E, "seq" | "ctx"> : never) : never;

/** How an attempt ends. Without `fatal` the backoff retries, after `delay` ms if given. */
interface Ending {
  readonly why: string;
  readonly fatal?: Fatal;
  /** The socket or TLS error code, for the state. */
  readonly code?: string;
  readonly delay?: number;
}

interface Attempt {
  readonly ac: AbortController;
  readonly reg: Registration;
  readonly queue: SendQueue;
  readonly link: Link;
  readonly target: Target;
  /**
   * The duration of the STS policy this TLS link gave, in seconds. Its expiry is moved
   * to this long after the link closes, as the sts spec asks.
   */
  stsDuration: number | undefined;
  /** When storeSts last wrote the policy. See STS_REFRESH_MS. */
  stsSavedAt: number;
  lastHeard: number;
  readonly openedAt: number;
  pingSentAt: number | undefined;
  /** The lag probe waiting for its PONG: its token and when it went. */
  lagProbe: { token: string; sentAt: number } | undefined;
  /** The round trip time of this link's last lag probe. */
  lagMs: number | undefined;
  /** Cancels the SASL timer. */
  saslTimer: AbortController | undefined;
  account: string | undefined;
  motdDone: boolean;
  /** Waiting for 900 after the NickServ IDENTIFY. */
  identifying: boolean;
  /**
   * While the WHOIS NickServ before the IDENTIFY waits for its 318 (#513): what the
   * reply says so far. "service" after a 313; "no-reply" once honk gave up waiting.
   */
  nickservCheck: { why: IdentifySkipped | "service" } | undefined;
  /** The token of the replay fence PING, while a Bouncer replays our channels. */
  fence: string | undefined;
  fenced: boolean;
  restored: string[];
  readySent: boolean;
  /** Set by holdRejoin, to its token: the rejoin and `ready` wait for its release. */
  rejoinHold: number | undefined;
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
  /** The last token of holdRejoin. */
  private holds = 0;
  private readonly stream: Stream;
  private readonly requests: Requests;
  private readonly channelState: Channels;
  readonly caps = new Caps();
  readonly isupport = new Isupport();
  private readonly clock: Clock;
  private readonly t: Timeouts;
  private readonly wanted: readonly string[];
  /** The controller of the current attempt, or of the wait before the next one. */
  private current: AbortController | undefined;
  private attempt: Attempt | undefined;
  private failures = 0;
  /** The last attempt's link ignored CAP (Registration.capUnanswered), and if it was held. */
  private lastIgnoredCap: "held" | "plain" | undefined;
  private attempts = 0;
  private fences = 0;
  private lives = 0;
  private lags = 0;
  /** Our nick before the line being handled now. See the "message" event. */
  private nickBefore: string;
  /** Set by an STS upgrade on a host with no stored policy (an IP address). */
  private upgrade: { port: number } | undefined;
  /** The plain-text probe ran since connect(): a port that keeps failing TLS costs one. */
  private probed = false;
  /** o.proxy, without its made-up user name once the proxy refused it (socks5.ts). */
  private proxy: ProxyServer | undefined;
  /**
   * How the passwords of readPassword and readServerPassword stand: "none" until a read
   * works, "fresh" on the attempt that read them, "kept" on the attempts after it. A
   * reconnect uses the kept ones, so a password manager behind a YubiKey asks for no
   * touch while you are away (#429).
   */
  private passwordsRead: "none" | "fresh" | "kept" = "none";
  private me: { nick: string; user: string | undefined; host: string | undefined };
  private snap: { key: string; value: Snapshot } | undefined;

  // Not readonly: useLogin adds a login made on this connection.
  constructor(private o: SessionOptions) {
    this.clock = o.clock ?? systemClock;
    this.proxy = o.proxy;
    this.t = { ...DEFAULT_TIMEOUTS, ...(o.proxy ? { connect: PROXY_CONNECT_MS } : {}), ...o.timeouts };
    this.wanted = o.caps ?? DEFAULT_CAPS;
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
      isupport: this.isupport,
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
        kickedKey: this.channelState.kickedKey(i),
        answersPart: this.channelState.answersPart(i),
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

  /** honk's own address on the current link, or undefined with no link or when it can't tell. See Link.local. */
  get localAddress(): string | undefined {
    return this.attempt?.link.local || undefined;
  }

  /**
   * Our prefix as others see it. Until honk learns it, guesses as long as USERLEN and
   * HOSTLEN allow. The guess is capped at 18 and 64, more than real servers use, so a
   * hostile value still leaves room for text in a line (#386).
   */
  get self(): SelfPrefix {
    return {
      nick: this.me.nick,
      user: this.me.user ?? "~".padEnd(Math.min(this.isupport.length("USERLEN") ?? 10, 18) + 1, "u"),
      host: this.me.host ?? "h".repeat(Math.min(this.isupport.length("HOSTLEN") ?? 63, 64)),
    };
  }

  /** soju and ZNC keep us in our channels and replay them. */
  get isBouncer(): boolean {
    return this.bouncer !== undefined;
  }

  /**
   * Which Bouncer this connection goes through: "soju", "ZNC", or undefined for none.
   * ZNC sends no BOUNCER_NETID. ergo offers znc.in/playback and znc.in/self-message too,
   * so only the old caps that only ZNC offers count.
   */
  get bouncer(): Bouncer | undefined {
    const offered = this.caps.offered;
    if (offered.has("soju.im/bouncer-networks") || this.isupport.has("BOUNCER_NETID")) return "soju";
    if (offered.has("znc.in/batch") || offered.has("znc.in/server-time-iso")) return "ZNC";
    return undefined;
  }

  /** This connection sent your away text before CAP END, with draft/pre-away (#381). */
  get awaySentEarly(): boolean {
    return this.attempt?.reg.awaySent ?? false;
  }

  /** The channels we are in on this connection. */
  get channels(): ChannelJoin[] {
    return this.channelState.list();
  }

  /** The channels from an earlier connection that wait for their JOIN to come back (or a Bouncer's replay). */
  get rejoining(): ChannelJoin[] {
    return this.channelState.toRejoin();
  }

  /**
   * Leaves `channel` on this Session's side: a reconnect does not join it again. It
   * sends nothing. Closing a channel's buffer calls it, so a channel closed while the
   * connection is down stays closed.
   */
  leave(channel: Param): void {
    this.channelState.leave(channel);
  }

  /**
   * Sends PART for `channel`, with `reason` cut to fit if it has one, and leaves it
   * (see leave). Until the server answers, a JOIN for it does not put you in it: see
   * isIn. Returns the reason as sent.
   */
  part(channel: Param, reason: string): string {
    const fitted = this.fit("PART", channel, reason);
    if (this.send("PART", fitted ? [channel, fitted] : [channel])) this.channelState.part(channel);
    return fitted;
  }

  /** True when you are in `channel`, or its JOIN is on the way (also a rejoin). See Channels.wantsIn. */
  wantsIn(channel: string): boolean {
    return this.channelState.wantsIn(channel);
  }

  /** The key of `channel`, a channel you are in, if it has one. */
  keyOf(channel: string): string | undefined {
    return this.channelState.keyOf(channel);
  }

  /** The key honk joins `channel` with, if this Session knows the channel. See Channels.joinKey. */
  joinKey(channel: string): { key: string | undefined } | undefined {
    return this.channelState.joinKey(channel);
  }

  /** True when you are in `channel` on this connection and have not sent PART for it. */
  isIn(channel: string): boolean {
    return this.channelState.isIn(channel);
  }

  get chathistoryLimit(): number | undefined {
    return this.isupport.chathistoryLimit;
  }

  /**
   * What one draft/multiline message may hold, from the cap value. Undefined when the
   * cap or batch is off, or the value has no max-bytes: send plain lines then.
   */
  get multiline(): MultilineLimits | undefined {
    if (!this.caps.has(MULTILINE_BATCH) || !this.caps.has("batch")) return undefined;
    return multilineLimits(this.caps.offered.get(MULTILINE_BATCH));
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
    this.lastIgnoredCap = undefined;
    // A person asked: an sts port from a CAP LS in this Session (never stored, as it
    // came on a plain link) can't keep honk on a dead port. A stored policy still holds.
    this.upgrade = undefined;
    this.probed = false;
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
    if (ac) this.end(ac, { why });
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
  send(command: string, params: Params = [], o: { tags?: Tags; lane?: Lane } = {}): boolean {
    const body = formatMessage(command, params);
    const line = o.tags ? formatMessage(command, params, o.tags) : body;
    return this.sendLine(line, body, `${command} line`, o.lane ?? "user");
  }

  /**
   * /raw: the user's text as one line, as typed. Only CR, LF and NUL are refused
   * (InvalidLineError), and a line over 510 bytes without its tags. Returns false when
   * not registered.
   */
  sendRaw(line: string): boolean {
    if (/[\r\n\0]/.test(line)) throw new InvalidLineError("a raw line has CR, LF or NUL");
    return this.sendLine(line, bodyOf(line), "raw line", "user");
  }

  /**
   * Lines that go out together, with nothing between them, such as a draft/multiline
   * batch (see multilineLines and SendQueue.pushGroup). Throws InvalidLineError as
   * sendRaw does, before anything goes out; false when not registered. After another
   * batch, it waits for the server (see SendQueue.pushGroup).
   */
  sendGroup(lines: readonly string[]): boolean {
    for (const line of lines) checkLength(bodyOf(line), "line");
    if (this.st.kind !== "registered") return false;
    this.attempt?.queue.pushGroup(lines, "user");
    return true;
  }

  /** Throws when `body` (the line without tags) is too long; false when not registered. */
  private sendLine(line: string, body: string, what: string, lane: Lane): boolean {
    checkLength(body, what);
    if (this.st.kind !== "registered") return false;
    this.write(line, lane);
    return true;
  }

  /**
   * PRIVMSG or NOTICE, split to fit; /me as CTCP ACTION. Returns the parts sent: none
   * when not registered.
   */
  say(target: Param, text: string, o: { action?: boolean; notice?: boolean } = {}): string[] {
    if (this.st.kind !== "registered") return [];
    const parts = this.split(target, text, o);
    for (const p of parts) this.send(o.notice ? "NOTICE" : "PRIVMSG", [target, p]);
    return parts;
  }

  /**
   * `text` cut to fit one line, as the server relays it to others: the text of a
   * TOPIC, or the reason of a PART or KICK, which can't be split. See cutText.
   *
   *   fit("TOPIC", "#honk", "a".repeat(520)) -> the first 465 or so "a"s
   */
  fit(command: string, target: Param, text: string): string {
    return cutText(text, this.room(command, target));
  }

  /**
   * The bytes left after "COMMAND target " in one line, as the server relays it to
   * others with your prefix. For the "+ooo a b c" of a MODE line, see modeLines.
   */
  room(command: string, target: Param): number {
    return textBudget(this.self, command, target);
  }

  /**
   * The parts say() would send, without sending them: each one fits one line. For a
   * caller that must know the lines before they go out, then sends each with send().
   */
  split(target: Param, text: string, o: { action?: boolean; notice?: boolean } = {}): string[] {
    const budget = textBudget(this.self, o.notice ? "NOTICE" : "PRIVMSG", target);
    return o.action ? splitAction(text, budget) : splitText(text, budget);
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
    const { sending, refused } = this.channelState.admit(channels);
    const lines = this.sendJoins(sending, (l) => this.write(l, "user"));
    return { lines, refused };
  }

  /**
   * draft/read-marker. With a time, moves your read marker for `target` there:
   * "MARKREAD #honk timestamp=2026-11-27T09:02:41.008Z". Without one, asks the server
   * for it ("MARKREAD bob"); the answer is a "markread" view. False when the cap is off
   * or honk is not registered.
   */
  markRead(target: Param, time?: number): boolean {
    if (!this.caps.has(READ_MARKER_CAP)) return false;
    return this.send("MARKREAD", time === undefined ? [target] : [target, timestampParam(time)], {
      lane: "background",
    });
  }

  request(command: string, params: Params, o?: RequestOptions): Promise<Reply> {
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

  /**
   * True if a password may go out on the current link: it is TLS, it reaches this
   * machine or a private network, or allowPlaintextPassword says so (#153). False with
   * no link.
   */
  get passwordSafe(): boolean {
    const a = this.attempt;
    return a !== undefined && !this.holdsPassword(a.target, a.link.peer);
  }

  /** A link without TLS to an address that is not private by definition (isPrivateAddress). */
  private plainToNonPrivate(target: Target, peer: string): boolean {
    return !target.tls && !isPrivateAddress(peer);
  }

  /** honk sends no password on such a link, unless allowPlaintextPassword (#153). */
  private holdsPassword(target: Target, peer: string): boolean {
    return this.plainToNonPrivate(target, peer) && !this.o.allowPlaintextPassword;
  }

  /**
   * Logs in to `account` with SASL PLAIN and `password` from the next attempt on: an
   * account made on this connection with REGISTER, which logged us in already.
   */
  useLogin(account: string, password: string): void {
    // The new account's password, not the one the command reads.
    this.o = { ...this.o, username: account, password, authMethod: "sasl", readPassword: undefined };
  }

  /** True if a reader gives a password: a new read may change it. */
  private get readsPasswords(): boolean {
    return this.o.readPassword !== undefined || this.o.readServerPassword !== undefined;
  }

  /** The account for SASL PLAIN, SCRAM and NickServ: the username, as honk uses it today. */
  private get account(): string {
    return this.o.username ?? this.o.nick;
  }

  /**
   * True if an attempt sends a password: PASS, SASL PLAIN, or the NickServ IDENTIFY.
   * Only SASL EXTERNAL logs in without one, so a new method counts until it says so.
   * SCRAM counts too: its proof lets someone who reads it guess the password offline.
   */
  private get sendsPassword(): boolean {
    return this.o.serverPassword !== undefined || (this.o.password !== undefined && this.authMethod !== "saslExternal");
  }

  /**
   * The SASL mechanisms for this attempt, best first (see RegConfig): "sasl" is
   * SCRAM-SHA-512, SCRAM-SHA-256, PLAIN; "scram" is the two SCRAMs only. New SCRAMs for
   * each attempt, so each has its own nonce.
   */
  private mechanisms(): Mechanism[] | undefined {
    const method = this.authMethod;
    const password = this.o.password;
    if (method === "saslExternal") return [external()];
    if (password === undefined || (method !== "sasl" && method !== "scram")) return undefined;
    const all = saslMethod(this.account, password);
    return method === "scram" ? all.filter((m) => m.name.startsWith("SCRAM-")) : all;
  }

  /**
   * True when "authMethod": "sasl" could log in here: the server offers sasl with no
   * list (any mechanism may work), or lists one of its mechanisms. Names match as
   * Registration matches them. False behind a Bouncer, whose SASL logs you in to the
   * Bouncer, not to the network's services.
   */
  get offersSaslMethod(): boolean {
    const value = this.caps.offered.get("sasl");
    if (value === undefined || this.isBouncer) return false;
    const listed = value.split(",").filter(Boolean);
    // Only the names are read, so any account and password do.
    return listed.length === 0 || saslMethod("x", "").some((m) => listed.includes(m.name));
  }

  /**
   * Where this attempt goes, when the stored STS policy that made it TLS ends, and if
   * the server asked for TLS with STS (a stored policy, or an upgrade in this run).
   */
  private target(): { target: Target; stsUntil: number | undefined; sts: boolean } {
    const key = this.stsKey();
    const policy = key === undefined ? undefined : this.o.sts?.get(key, this.clock.now());
    const up = policy ?? this.upgrade;
    const base = {
      host: this.o.host,
      ...(this.o.ca ? { ca: this.o.ca } : {}),
      ...(this.o.fingerprint ? { fingerprint: this.o.fingerprint } : {}),
      ...(this.o.servername ? { servername: this.o.servername } : {}),
      ...(this.o.cert ? { cert: this.o.cert, key: this.o.key } : {}),
      ...(this.proxy ? { proxy: this.proxy } : {}),
    };
    const sts = up !== undefined;
    if (up && !this.o.tls) return { target: { ...base, tls: true, port: up.port }, stsUntil: policy?.expiresAt, sts };
    return { target: { ...base, tls: this.o.tls, port: this.o.port }, stsUntil: undefined, sts };
  }

  private startAttempt(): void {
    const ac = new AbortController();
    this.current = ac;
    void this.run(++this.attempts, ac);
  }

  private async run(n: number, ac: AbortController): Promise<void> {
    const signal = ac.signal;
    const { target, stsUntil, sts } = this.target();
    const tlsFromSts = stsUntil !== undefined;
    this.set({ kind: "connecting", attempt: n, host: target.host, port: target.port, tls: target.tls, tlsFromSts });
    if (this.passwordsRead === "none") {
      try {
        await this.readPasswords(signal);
      } catch (e) {
        if (signal.aborted) return;
        const text = e instanceof Error ? e.message : String(e);
        return this.end(ac, { why: text, fatal: { code: "password-command", text } });
      }
      if (signal.aborted) return;
      this.passwordsRead = "fresh";
    } else {
      this.passwordsRead = "kept";
    }
    let link: Link;
    // The signal given to open() owns the socket for its whole life. So the connect
    // timeout gets its own controller, and `connected` cancels the timer.
    const timeout = new AbortController();
    try {
      const connected = new AbortController();
      after(
        this.clock,
        this.t.connect,
        () => timeout.abort(new ConnectTimeoutError(`connect timed out after ${this.t.connect / 1000} s`)),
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
      // A stop or a timeout closes the socket, which is no refusal.
      if (e instanceof MadeUpUserRefused && this.proxy && !signal.aborted && !timeout.signal.aborted) {
        this.proxy = { ...this.proxy, madeUpUser: undefined };
      }
      // The proxy's certificate: a retry gets the same, and /trust is no fix (#541).
      if (e instanceof ProxyCertRejected) {
        const { host, port, certCode, names } = e;
        return this.end(ac, { why: text, fatal: { code: "proxy-cert", host, port, certCode, ...(names.length ? { names } : {}) }, code });
      }
      // Only a certificate error is fatal, with or without STS. ENOTFOUND, ECONNREFUSED
      // and timeouts back off; with an STS policy the next try is TLS again, never plain.
      if (target.tls && isCertError(e)) {
        const names = code === "ERR_TLS_CERT_ALTNAME_INVALID" ? certNames(e) : [];
        // Not after STS made this TLS: the config said plain text, and a failed upgrade
        // must stay a failure (the sts spec). A stored policy also came from a trusted certificate.
        const pinnable = !sts && code !== undefined && isPinnable(code);
        const fingerprint = sentFingerprint(e) ?? (pinnable ? await this.readFingerprint(target, signal) : undefined);
        const fatal = {
          code: "tls-failed",
          text,
          ...(names.length ? { names } : {}),
          ...(tlsFromSts ? { stsUntil } : {}),
          ...(pinnable ? { pinnable: true as const } : {}),
          ...(fingerprint ? { fingerprint } : {}),
        } as const;
        return this.end(ac, { why: text, fatal, code });
      }
      // A plain-text port: stop at once, as a retry would get the same. Never after STS:
      // the server promised TLS there. One probe per connect(), not one per retry.
      if (this.o.tls && !sts && !this.probed && !signal.aborted && mayBePlainText(e)) {
        this.probed = true;
        if (await this.speaksPlainIrc(target, signal)) return this.end(ac, { why: text, fatal: { code: "no-tls" }, code });
      }
      return this.end(ac, { why: text, code });
    }
    // Anyone on the path reads a password sent without TLS. The check is on the address
    // the socket reached: a Bouncer on this machine or a private network passes, by any
    // name (isPrivateAddress); a global or carrier-grade NAT address does not. An STS
    // upgrade made `target` TLS, so it passes too. Without the flag nothing secret goes
    // out: Registration sends CAP LS alone, to see if the server offers STS (#158).
    const exposed = this.sendsPassword && this.plainToNonPrivate(target, link.peer);
    const hold = this.sendsPassword && this.holdsPassword(target, link.peer) ? { address: link.peer } : undefined;
    try {
      if (signal.aborted) return;
      signal.addEventListener("abort", () => link.close(), { once: true });
      await this.readLoop(n, ac, link, target, { warn: exposed && !hold, hold });
    } finally {
      link.close();
    }
  }

  /**
   * The next attempt runs readPassword and readServerPassword again, as for a typed
   * /connect. Without this, the Session keeps the passwords they gave.
   */
  readPasswordsAgain(): void {
    this.passwordsRead = "none";
  }

  /** Runs readPassword and readServerPassword, for this attempt and the next ones until a new read. */
  private async readPasswords(signal: AbortSignal): Promise<void> {
    const { readPassword, readServerPassword } = this.o;
    const [password, serverPassword] = await Promise.all([readPassword?.(signal), readServerPassword?.(signal)]);
    this.o = {
      ...this.o,
      ...(password !== undefined ? { password } : {}),
      ...(serverPassword !== undefined ? { serverPassword } : {}),
    };
  }

  /**
   * The fingerprint of a certificate honk just rejected, for the error text: Bun drops
   * the certificate with the error, so one more connection reads it. It checks nothing
   * and writes nothing. undefined if that fails or takes too long.
   */
  private readFingerprint(target: Target, signal: AbortSignal): Promise<string | undefined> {
    const transport = this.o.transport ?? tcpTransport;
    if (!transport.fingerprint) return Promise.resolve(undefined);
    // A Transport's answer goes into the text: only a real fingerprint does.
    return this.probe(signal, undefined, async (probe) => parseFingerprint(await transport.fingerprint!(target, probe)));
  }

  /**
   * Runs one short extra connection: `run` gets a signal that aborts after PROBE_MS, or
   * with `signal`. `fallback` if it throws. Its link is closed when it ends.
   */
  private async probe<T>(signal: AbortSignal, fallback: T, run: (probe: AbortSignal) => Promise<T>): Promise<T> {
    const done = new AbortController();
    const probe = AbortSignal.any([signal, done.signal]);
    after(this.clock, PROBE_MS, () => done.abort(new Error(`the probe took over ${PROBE_MS / 1000} s`)), probe);
    try {
      return await run(probe);
    } catch {
      return fallback;
    } finally {
      done.abort(); // closes the link
    }
  }

  /**
   * After a TLS hello failed: does the port speak IRC in plain text? One plain
   * connection sends CAP LS, which holds no secret, and reads the first line:
   *
   *   ":tantalum.libera.chat NOTICE * :*** Checking Ident"  -> true
   *   "HTTP/1.1 400 Bad Request", a TLS alert, silence       -> false
   */
  private speaksPlainIrc(target: Target, signal: AbortSignal): Promise<boolean> {
    return this.probe(signal, false, async (probe) => {
      const link = await (this.o.transport ?? tcpTransport).open({ ...target, tls: false }, probe);
      link.write("CAP LS 302");
      const framer = new LineFramer(PLAIN_PROBE_BYTES);
      for await (const chunk of link.chunks()) {
        for (const ev of framer.push(chunk)) {
          if (ev.kind === "too-long") return false;
          const text = decodeLine(ev.bytes).text;
          if (text.trim()) return isPlainIrcGreeting(parseMessage(text));
        }
      }
      return false;
    });
  }

  private async readLoop(
    n: number,
    ac: AbortController,
    link: Link,
    target: Target,
    password: { warn: boolean; hold: { address: string } | undefined },
  ): Promise<void> {
    const signal = ac.signal;
    const away = this.o.away?.();
    const sasl = this.mechanisms();
    const reg = new Registration({
      nick: this.o.nick,
      altNicks: this.o.altNicks?.(),
      username: this.account,
      realname: this.o.realname ?? this.o.nick,
      tls: target.tls,
      wanted: this.wanted,
      caps: this.caps,
      ...(this.o.serverPassword !== undefined ? { serverPassword: this.o.serverPassword } : {}),
      ...(sasl ? { sasl } : {}),
      ...(away ? { away } : {}),
      ...(password.hold ? { plaintextHold: password.hold } : {}),
      ...(this.lastIgnoredCap ? { capIgnored: true } : {}),
    });
    const rate = this.o.rate === false ? undefined : (this.o.rate ?? DEFAULT_RATE);
    const window = this.o.window === false ? undefined : (this.o.window ?? DEFAULT_WINDOW);
    const queue = new SendQueue(
      (l, lane) => {
        if (this.o.trace) this.trace({ kind: "out", text: redact(l, this.account, reg.mechanism) });
        link.write(l);
        this.requests.sent(l);
        if (lane !== "immediate" || isMarker(l)) this.emit({ kind: "sent", line: l, lane });
      },
      this.clock,
      signal,
      rate,
      window,
      this.o.batchPauseMs,
    );
    const a: Attempt = {
      ac,
      reg,
      queue,
      link,
      target,
      stsDuration: undefined,
      stsSavedAt: 0,
      lastHeard: this.clock.now(),
      openedAt: this.clock.now(),
      pingSentAt: undefined,
      lagProbe: undefined,
      lagMs: undefined,
      saslTimer: undefined,
      account: undefined,
      motdDone: false,
      identifying: false,
      nickservCheck: undefined,
      fence: undefined,
      fenced: false,
      restored: [],
      readySent: false,
      rejoinHold: undefined,
    };
    this.attempt = a;
    this.caps.reset();
    this.isupport.clear();
    this.channelState.newConnection();
    this.me = { nick: this.o.nick, user: undefined, host: undefined };
    this.set({ kind: "registering", attempt: n, plaintextPassword: password.warn });
    after(this.clock, this.t.register, () => {
      if (!reg.done) this.end(ac, { why: `no welcome after ${this.t.register / 1000} s` });
    }, signal);
    this.tick(a);
    this.lagTick(a);
    for (const out of reg.start()) this.onReg(a, out);

    const framer = new LineFramer();
    let heard = false;
    const burst = new ReadBurst(
      (reading) => this.o.onReadBurst?.(reading),
      () => this.clock.now(),
      (e) => this.bug(e, "listener on a read burst"),
    );
    // See PROXY_CLOSED_SILENTLY; connectSocket does the same for a TLS handshake.
    const silentProxy = () => (!heard && a.target.proxy ? { why: PROXY_CLOSED_SILENTLY } : undefined);
    try {
      for await (const chunk of burst.chunks(link.chunks())) {
        if (signal.aborted) break;
        heard = true;
        a.lastHeard = this.clock.now();
        a.pingSentAt = undefined;
        for (const ev of framer.push(chunk)) {
          if (ev.kind === "too-long") {
            this.trace({ kind: "note", text: `dropped a line of ${ev.bytes} bytes` });
            this.emit({ kind: "too-long", bytes: ev.bytes });
            continue;
          }
          const { text, encoding } = decodeLine(ev.bytes);
          // Only with a trace: redact() runs five regexes for each line.
          if (this.o.trace) this.trace({ kind: "in", text: redact(text, this.account, reg.mechanism), encoding });
          const msg = parseMessage(text);
          const derive = msg && this.onLine(a, msg, encoding);
          if (derive) await this.afterDerive(a, derive);
          if (signal.aborted) break;
          if (burst.due()) {
            await burst.pause();
            if (signal.aborted) break;
          }
        }
      }
      this.end(ac, silentProxy() ?? { why: "connection closed by the server" });
    } catch (e) {
      this.end(ac, (isReset(e) && silentProxy()) || { why: e instanceof Error ? e.message : String(e), code: errorCode(e) });
    }
  }

  /**
   * The lag probe: a PING whose PONG gives the round trip time to the server (through
   * a Bouncer, to the Bouncer). It goes in the "immediate" lane, so pacing doesn't add
   * to it. Only one waits at a time; the app shows the wait growing until the PONG.
   * None goes during a Bouncer's replay: its PONG would come after the whole replay.
   * The liveness PING and its timeout don't look at it.
   */
  private lagTick(a: Attempt): void {
    after(this.clock, this.t.lag, () => {
      const now = this.clock.now();
      const waiting = a.lagProbe;
      if (waiting && now - waiting.sentAt >= this.t.pongWait && a.lastHeard > waiting.sentAt) {
        // The link works, but this PING got no PONG: the lag is unknown. The next tick tries again.
        a.lagProbe = undefined;
        a.lagMs = undefined;
        this.emit({ kind: "lag", ms: undefined, waitingSince: undefined });
      } else if (a.reg.done && a.fence === undefined && !waiting) {
        a.lagProbe = { token: `honk-lag-${++this.lags}`, sentAt: now };
        a.queue.push(`PING :${a.lagProbe.token}`, "immediate");
        this.emit({ kind: "lag", ms: a.lagMs, waitingSince: now });
      }
      this.lagTick(a);
    }, a.ac.signal);
  }

  /** Every 5 s: PING after silence, dead after no answer, idle batches closed. */
  private tick(a: Attempt): void {
    after(this.clock, 5_000, () => {
      const now = this.clock.now();
      this.stream.sweep();
      if (a.stsDuration && now - a.stsSavedAt >= stsRefreshMs(a.stsDuration)) this.storeSts(a, a.stsDuration);
      if (a.reg.done) {
        if (a.pingSentAt === undefined && now - a.lastHeard >= this.t.pingAfter) {
          a.pingSentAt = now;
          a.queue.push(`PING :honk-live-${++this.lives}`, "immediate");
        } else if (a.pingSentAt !== undefined && now - a.pingSentAt >= this.t.pongWait) {
          const waited = Math.round((now - a.pingSentAt) / 1000);
          const silent = Math.round((now - a.lastHeard) / 1000);
          return this.end(a.ac, { why: `ping timeout: no reply ${waited} s after our PING, ${silent} s of silence` });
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
  private onLine(a: Attempt, m: Message, encoding: Encoding): KeyRequest | undefined {
    let end: Ending | undefined;
    let derive: KeyRequest | undefined;
    this.nickBefore = this.me.nick;
    const welcomed = a.reg.done; // the first 001 belongs to registration
    if (!a.reg.done) {
      for (const out of a.reg.handle(m)) {
        if (out.kind === "derive") derive = out.request;
        else end ??= this.onReg(a, out);
      }
      if (!end) this.watchSasl(a, m, derive !== undefined);
    } else if (m.command === "PING") {
      a.queue.push(pong(m), "immediate");
    }
    const ours = this.nickservReply(a, m);
    if (welcomed && !ours) end ??= this.afterWelcome(a, m);
    if (m.command === "ERROR") {
      const text = m.params[0] ?? "";
      end ??= BAN_TEXT.test(text)
        ? { why: `server said: ${text}`, fatal: { code: "banned", text } }
        : { why: `server said: ${text}` };
    }
    if (!ours) this.stream.receive(m, encoding);
    if (end) {
      this.end(a.ac, end);
      return undefined;
    }
    this.checkReady(a);
    return derive;
  }

  /**
   * The SASL timeout: no answer for `timeouts.sasl` while SASL is going on ends the
   * attempt with a reason, and the backoff retries. Each AUTHENTICATE from the server
   * starts the wait over. While honk makes its answer (`answering`, see afterDerive) the
   * timer is off: that time is honk's, not the server's.
   */
  private watchSasl(a: Attempt, m: Message, answering = false): void {
    if (!a.reg.saslWaiting || answering) {
      a.saslTimer?.abort();
      a.saslTimer = undefined;
      return;
    }
    if (a.saslTimer && m.command !== "AUTHENTICATE") return;
    this.startSaslTimer(a);
  }

  /** Starts the SASL wait over: the server has `timeouts.sasl` to answer. */
  private startSaslTimer(a: Attempt): void {
    a.saslTimer?.abort();
    const timer = new AbortController();
    a.saslTimer = timer;
    const secs = this.t.sasl / 1000;
    after(this.clock, this.t.sasl, () => {
      if (a.reg.saslWaiting) this.end(a.ac, { why: `SASL: the server's services did not answer in ${secs} s` });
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
        this.end(a.ac, { why: `STS: moving to TLS on port ${out.port}`, delay: 0 });
        return undefined;
      case "sts-policy":
        this.storeSts(a, out.duration);
        return undefined;
      case "registered":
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
      case "derive":
        // onLine takes it: only an answer to a server line needs a key.
        throw new Error("a Registration derive outside a server line");
    }
  }

  /**
   * A Registration "derive": SCRAM's PBKDF2, in the thread pool (#660). Only this
   * connection's read loop waits; the next lines stay in the socket. An attempt that
   * ended meanwhile drops the key. The SASL timer starts once the answer is out (see
   * watchSasl).
   */
  private async afterDerive(a: Attempt, request: KeyRequest): Promise<void> {
    const key = await deriveKey(request);
    if (a.ac.signal.aborted) return;
    let end: Ending | undefined;
    for (const out of a.reg.keyReady(key)) end ??= this.onReg(a, out);
    if (end) return this.end(a.ac, end);
    if (a.reg.saslWaiting) this.startSaslTimer(a);
    this.checkReady(a);
  }

  /**
   * The NickServ method: IDENTIFY after 001, never before (#152; four lab servers
   * answer 451 before it). First a WHOIS NickServ (#513): see nickservReply. Each
   * wait, for the WHOIS reply and then for 900, lasts at most `timeouts.identify`,
   * and `ready` waits for both.
   */
  private identify(a: Attempt): void {
    if (this.authMethod !== "NickServ" || this.o.password === undefined) return;
    a.identifying = true;
    const check: NonNullable<Attempt["nickservCheck"]> = { why: "not-a-service" };
    a.nickservCheck = check;
    a.queue.push("WHOIS NickServ", "immediate");
    after(this.clock, this.t.identify, () => {
      if (a.nickservCheck !== check) return;
      // Given up. A late reply is still hidden, and never sends the password: the user was told it stays.
      check.why = "no-reply";
      this.skipIdentify(a, "no-reply");
      this.checkReady(a);
    }, a.ac.signal);
  }

  /**
   * The reply to the WHOIS NickServ that identify() sent. A 313 says NickServ is a
   * network service (Atheme, ergo and InspIRCd all send one for it), and so does
   * ngIRCd's 310 "is an IRC service" (elsewhere 310 marks a helper, who must be an
   * oper). Only then does the password go, at the 318. Anyone can take the nick
   * while services are down.
   * True for a line of that reply: it is honk's own, so it is not passed on.
   */
  private nickservReply(a: Attempt, m: Message): boolean {
    const check = a.nickservCheck;
    if (!check || !WHOIS_REPLIES.has(m.command)) return false;
    // "NickServ" has none of []\^, so it folds to "nickserv" under every CASEMAPPING.
    if (this.isupport.fold(m.params[1] ?? "") !== "nickserv") return false;
    if (m.command !== "318") {
      if ((m.command === "313" || m.command === "310") && check.why !== "no-reply") check.why = "service";
      if (m.command === "401" && check.why === "not-a-service") check.why = "not-online";
      return true;
    }
    a.nickservCheck = undefined;
    if (check.why === "no-reply") return true;
    if (check.why !== "service") {
      this.skipIdentify(a, check.why);
      return true;
    }
    a.queue.push(formatMessage("PRIVMSG", ["NickServ", `IDENTIFY ${this.account} ${this.o.password}`]), "immediate");
    after(this.clock, this.t.identify, () => {
      if (!a.identifying) return;
      a.identifying = false;
      this.trace({ kind: "note", text: `NickServ: no 900 in ${this.t.identify / 1000} s` });
      this.checkReady(a);
    }, a.ac.signal);
    return true;
  }

  /** The password stays: `ready` no longer waits for a 900, and the user is told why. */
  private skipIdentify(a: Attempt, why: IdentifySkipped): void {
    a.identifying = false;
    this.trace({ kind: "note", text: `NickServ ${why}: IDENTIFY not sent` });
    this.emit({ kind: "identify-skipped", why });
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
    if (a.ac.signal.aborted || a.readySent || !a.reg.done || !a.motdDone || a.rejoinHold !== undefined) return;
    if (a.identifying || a.fence !== undefined) return;
    a.readySent = true;
    this.emit({ kind: "ready", isupport: new Map(this.isupport.entries()), account: a.account, restored: [...a.restored] });
  }

  private afterWelcome(a: Attempt, m: Message): Ending | undefined {
    // History never changes live state: ergo's event-playback replays our old NICK and JOIN.
    if (this.stream.inHistory(m)) return undefined;
    switch (m.command) {
      case "005":
        this.isupport.apply(m.params);
        if (this.isupport.safeRate) a.queue.setRate(undefined);
        return undefined;
      case "CAP": {
        const sub = (m.params[1] ?? "").toUpperCase();
        const list = m.params.at(-1) ?? "";
        if (sub === "NEW") {
          const added = this.caps.added(list);
          const want = added.filter((c) => this.wanted.includes(c) && !this.caps.has(c));
          if (want.length > 0) a.queue.push(`CAP REQ :${want.join(" ")}`, "immediate");
          const sts = added.includes("sts") && stsOut(this.caps.offered.get("sts") ?? "", a.target.tls);
          const same = sts && sts.kind === "sts-policy" && sts.duration === a.stsDuration;
          if (sts && !(same && this.clock.now() - a.stsSavedAt < STS_MIN_WRITE_MS)) this.onReg(a, sts);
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
        a.rejoinHold = undefined;
        a.readySent = false;
        a.fenced = false;
        this.me.nick = m.params[0] ?? this.me.nick;
        this.set({ kind: "registered", nick: this.me.nick, since: this.clock.now() });
        if (this.isBouncer) this.startFence(a);
        return undefined;
      case "PONG": {
        const token = m.params.at(-1) ?? "";
        if (token === a.lagProbe?.token) {
          const ms = this.clock.now() - a.lagProbe.sentAt;
          a.lagProbe = undefined;
          a.lagMs = ms;
          this.emit({ kind: "lag", ms, waitingSince: undefined });
          return undefined;
        }
        if (!a.queue.pong(token) && token === a.fence) a.fence = undefined;
        return undefined;
      }
      case "900": // logged in: after SASL (soju sends it after 001), or after NickServ IDENTIFY
        a.account = m.params[2] ?? a.account;
        a.identifying = false;
        return undefined;
      case "NICK":
        if (this.fromMe(m)) this.me.nick = m.params[0] ?? this.me.nick;
        return undefined;
      case "JOIN": {
        const from = m.source === undefined ? undefined : parseSource(m.source);
        if (this.fromMe(m) && from?.user && from.host) this.me = { ...this.me, user: from.user, host: from.host };
        return undefined;
      }
      case "CHGHOST":
        if (this.fromMe(m)) this.me = { ...this.me, user: m.params[0], host: m.params[1] };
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

  /** True when we sent `m`. Folded only for the commands that ask: most lines are PRIVMSG. */
  private fromMe(m: Message): boolean {
    return this.isupport.fold(nickOf(m)) === this.isupport.fold(this.me.nick);
  }

  private afterMotd(a: Attempt): void {
    this.emit({ kind: "motd-end" });
    if (a.rejoinHold === undefined) this.rejoin(a);
  }

  /**
   * Holds the rejoin after the MOTD, and `ready`, until the returned function is called.
   * Called in a "motd-end" handler, while the app still has lines to send first: a
   * server's onConnect list with a /delay in it. The release does nothing once this
   * connection has ended, or a second 001 started over: then nothing is held.
   *
   *   session.on("motd-end") -> const release = session.holdRejoin()
   *   ... 3 s later, the last onConnect line sent -> release(): JOINs, then "ready"
   */
  holdRejoin(): () => void {
    const a = this.attempt;
    if (!a) return () => {};
    const token = ++this.holds;
    a.rejoinHold = token;
    return () => {
      if (a.rejoinHold !== token || a !== this.attempt || a.ac.signal.aborted) return;
      a.rejoinHold = undefined;
      this.rejoin(a);
      this.checkReady(a);
    };
  }

  /** After the MOTD: our channels again, or through a Bouncer, the fence for its replay. */
  private rejoin(a: Attempt): void {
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
    this.sendJoins(list, (l) => a.queue.push(l, "user"));
  }

  /** Sends JOIN lines for `channels` through `push`, and notes them (see Channels.wantsIn). */
  private sendJoins(channels: readonly ChannelJoin[], push: (line: string) => void): string[] {
    const lines = packJoin(channels, { targmax: this.isupport.targmax("JOIN") });
    for (const l of lines) push(l);
    this.channelState.sentJoins(channels);
    return lines;
  }

  /** Ends attempt `ac` once. Later calls for the same attempt do nothing. */
  private end(ac: AbortController, { why, fatal, code, delay }: Ending): void {
    if (ac.signal.aborted || ac !== this.current) return;
    const a = this.attempt;
    const long = a !== undefined && this.clock.now() - a.openedAt >= IGNORED_CAP_MS;
    const ignored = long ? a.reg.ignoredCap : undefined;
    // The second held attempt in a row that ignored CAP stops honk.
    if (ignored && this.lastIgnoredCap === "held") fatal ??= ignored;
    this.lastIgnoredCap = long && a.reg.capUnanswered ? (ignored ? "held" : "plain") : undefined;
    // A kept password that the server refuses may have changed since: read it again and
    // retry at once. A password just read that fails stops honk, as any wrong password.
    if ((fatal?.code === "sasl-failed" || fatal?.code === "password-refused") && this.passwordsRead === "kept" && this.readsPasswords) {
      this.passwordsRead = "none";
      fatal = undefined;
      delay = 0;
      why = PASSWORD_READ_AGAIN;
    }
    ac.abort(new DisconnectedError(why));
    this.cleanup(new DisconnectedError(why));
    if (fatal) return this.set({ kind: "stopped", why, fatal, ...(code ? { code } : {}) });
    const ms = delay ?? this.backoff(++this.failures);
    const wait = new AbortController();
    this.current = wait;
    this.set({
      kind: "waiting",
      attempt: this.attempts + 1,
      retryAt: this.clock.now() + ms,
      why,
      failures: this.failures,
      ...(code ? { code } : {}),
    });
    this.trace({ kind: "note", text: `next attempt in ${(ms / 1000).toFixed(1)} s` });
    after(this.clock, ms, () => this.startAttempt(), wait.signal);
  }

  /**
   * The host this Session's STS policy is kept for. None with a servername: the policy is
   * that name's, such as at the far end of an "ssh -L" to localhost, and kept for the
   * host it would move other servers there to TLS (#489).
   */
  private stsKey(): string | undefined {
    return this.o.servername ? undefined : this.o.host;
  }

  /** Keeps the STS policy of a TLS link: it expires `duration` seconds from now. 0 removes it. */
  private storeSts(a: Attempt, duration: number): void {
    const key = this.stsKey();
    if (key === undefined) return;
    a.stsDuration = duration;
    a.stsSavedAt = this.clock.now();
    this.o.sts?.set(key, { port: a.target.port, duration, expiresAt: this.clock.now() + duration * 1000 });
  }

  private cleanup(err: Error): void {
    // The sts spec: "clients MUST reschedule the expiry time when closing connections".
    if (this.attempt?.stsDuration) this.storeSts(this.attempt, this.attempt.stsDuration);
    const dropped = this.attempt?.queue.clear() ?? 0;
    if (dropped > 0) this.trace({ kind: "note", text: `${dropped} queued lines dropped` });
    this.attempt = undefined;
    this.requests.rejectAll(err);
    this.stream.reset();
  }

  /** 2 s (timeouts.backoff) x 2^(n-1), at most 60 s, +-25%. */
  private backoff(n: number): number {
    const base = Math.min(60_000, this.t.backoff * 2 ** (n - 1));
    return Math.round(base * (0.75 + 0.5 * (this.o.random ?? Math.random)()));
  }

  private write(line: string, lane: Lane): void {
    this.attempt?.queue.push(line, lane);
  }

  private trace(t: Trace): void {
    this.o.trace?.(t);
  }

  private bug(err: unknown, where: string): void {
    if (this.o.onBug) this.o.onBug(err, where);
    else sayError(`honk protocol bug in ${where}: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  }
}

/** A line without its tags: "@batch=x PRIVMSG #c hi" -> "PRIVMSG #c hi". */
function bodyOf(line: string): string {
  return line.startsWith("@") ? line.slice(line.indexOf(" ") + 1) : line;
}

/** Throws InvalidLineError when `body` (a line without tags) is over 510 bytes. */
function checkLength(body: string, what: string): void {
  const bytes = byteLength(body);
  if (bytes > MAX_SEND_BYTES) throw new InvalidLineError(`${what} of ${bytes} bytes; the most is ${MAX_SEND_BYTES}`);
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

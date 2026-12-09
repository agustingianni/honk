/**
 * A fake IRC server for testing honk by hand and from `bun test`. It is not a real ircd:
 * it keeps just enough state (clients, channels, fake users, history) to look like one,
 * and it has methods to make things happen (someone talks, a join fails, the link drops).
 *
 *   const irc = await FakeIrcd.start({ port: 0, network: "alpha" });
 *   irc.say("alice", "#honk", "hi there");
 *   irc.ban("#secret");          // JOIN #secret now gets 474
 *   await irc.stop();
 *
 * dev/fakeircd/cli.ts runs it from the command line, with an HTTP control port.
 */
import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { connect as netConnect, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer as createTlsServer, type Server as TlsServer, TLSSocket } from "node:tls";
import { type Clock, systemClock } from "../../src/clock.ts";
import { parseModes } from "../../src/irc/protocol/channels.ts";
import { DEFAULT_CHANMODES } from "../../src/irc/protocol/isupport.ts";
import { parseCtcp } from "../../src/irc/protocol/view.ts";
import { applyUserModes } from "../../src/irc/userModes.ts";
import { makeSelfSignedCert } from "./testing.ts";
import { LineSplitter, parseLine, parseTimestampParam } from "../../src/irc/ircLine.ts";
import { timestampParam } from "../../src/irc/protocol/message.ts";
import { type Casemapping, DEFAULT_CASEMAPPING, nameKey } from "../../src/irc/protocol/casemapping.ts";

export interface FakeIrcdOptions {
  /** 0 picks a free port. Default 0. */
  port?: number;
  /** Default 127.0.0.1. */
  host?: string;
  /** The NETWORK= name in 005, which honk shows as the server name. Default "FakeNet". */
  network?: string;
  /** Speak TLS with a self-signed cert made by openssl at start. See `certPath`. */
  tls?: boolean;
  /**
   * With `tls`: the one DNS name the cert is for, such as "irc.fake.test", so a connect
   * to 127.0.0.1 fails the name check, as through an SSH tunnel. Default localhost and 127.0.0.1.
   */
  certName?: string;
  /** Users in a channel the first time someone joins it. Default ["@alice", "+bob", "carol"]. */
  defaultUsers?: string[];
  /** Called with every line in and out, such as "[1] << NICK goose". */
  log?: (line: string) => void;
  /** Wait this long after a TCP connect before answering anything. Default 0. */
  acceptDelayMs?: number;
  /**
   * The CASEMAPPING= in 005, which also decides which names are the same here. null
   * sends none, and names fold as rfc1459, as the spec says. Default "ascii".
   */
  casemapping?: Casemapping | null;
}

export interface ClientInfo {
  id: number;
  nick: string | null;
  registered: boolean;
  caps: string[];
  channels: string[];
  account: string | null;
}

/** A line a client sent, as parsed by the server. */
export interface ReceivedLine {
  client: number;
  raw: string;
  command: string;
  params: string[];
}

interface Client {
  id: number;
  sock: Socket;
  nick: string | null;
  user: string | null;
  registered: boolean;
  capNegotiating: boolean;
  caps: Set<string>;
  /** The mechanism of the SASL exchange going on: "PLAIN" or "EXTERNAL". */
  saslPending: "PLAIN" | "EXTERNAL" | null;
  account: string | null;
  /** The nicks this client MONITORs: folded nick -> nick as sent. */
  monitors: Map<string, string>;
  /** The AWAY text sent before registration (draft/pre-away). */
  preAway: string | null;
  /** The draft/multiline batch this client has open. See onBatchLine. */
  batch: { ref: string; target: string; command: string | null; parts: MultilinePart[] } | null;
  /** Its user modes, as letters: "iw". */
  userModes: string;
}

interface Member {
  nick: string;
  /** Mode prefix: "@", "+" or "". */
  prefix: string;
  client?: Client;
}

interface Channel {
  name: string;
  topic: string;
  topicBy: string;
  key: string | null;
  members: Map<string, Member>;
  /** The masks of each list mode, such as "b" (bans), as MODE set them. */
  lists: Map<string, ListEntry[]>;
}

/** One entry of a channel's ban, exception, invite exception or quiet list. */
interface ListEntry {
  mask: string;
  setBy: string;
  /** Unix seconds. */
  setAt: number;
}

/**
 * The numerics that list each list mode, and the letter a quiet list repeats in its
 * entries ("728 goose #honk q mask ..."). The e and I lists need ops, as on hybrid.
 */
const LIST_REPLIES: Readonly<Record<string, { entry: string; end: string; endText: string; needOp: boolean }>> = {
  b: { entry: "367", end: "368", endText: "End of channel ban list", needOp: false },
  e: { entry: "348", end: "349", endText: "End of channel exception list", needOp: true },
  I: { entry: "346", end: "347", endText: "End of channel invite list", needOp: true },
  q: { entry: "728", end: "729", endText: "End of channel quiet list", needOp: false },
};

interface StoredMessage {
  time: number;
  msgid: string;
  from: string;
  /** An EVENT plays back as `text`, such as "JOIN #honk": see onChathistory. */
  command: "PRIVMSG" | "NOTICE" | "EVENT";
  /** The channel. A QUIT or NICK is kept once in each channel the nick was in. */
  target: string;
  /** For a draft/multiline message, its lines joined with "\n" (or nothing, for a concat line). */
  text: string;
  /** The lines of a draft/multiline message, as sent. */
  lines?: MultilinePart[];
}

/** One line of a draft/multiline batch. */
interface MultilinePart {
  text: string;
  /** It had the draft/multiline-concat tag: it joins the line before it without "\n". */
  concat: boolean;
}

const SERVER_NAME = "fake.irc";
const CAPS = [
  "away-notify",
  "batch",
  "draft/channel-rename",
  "draft/chathistory",
  "draft/event-playback",
  "draft/message-redaction",
  "draft/multiline",
  "draft/pre-away",
  "draft/read-marker",
  "echo-message",
  "labeled-response",
  "message-tags",
  "sasl",
  "server-time",
  "setname",
];
/** A cap's name without its value: "sasl" for "sasl=PLAIN". */
export const capName = (cap: string): string => cap.split("=")[0]!;

/** Mode letters and prefixes, highest first, as sent in 005 PREFIX. */
const PREFIXES = "@+";
const FILLER_NICKS = ["alice", "bob", "carol"];

const isChannel = (s: string) => s.startsWith("#");
const hostmask = (nick: string) => `${nick}!${nick.toLowerCase()}@fake.host`;

/** Makes a self-signed cert for `name`, or for localhost and 127.0.0.1. Needs openssl on the PATH. */
function makeCert(name?: string): { cert: string; key: string; certPath: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "fakeircd-"));
  const altNames = name ? `DNS:${name}` : "DNS:localhost,IP:127.0.0.1";
  const { certPath, keyPath } = makeSelfSignedCert(dir, name ?? "localhost", ["-addext", `subjectAltName=${altNames}`]);
  return {
    cert: readFileSync(certPath, "utf-8"),
    key: readFileSync(keyPath, "utf-8"),
    certPath,
    dir,
  };
}

/**
 * The ways failList can make a LIST fail:
 * "refuse": 263 (try again later) and an empty 323, as Solanum answers while its
 * server-wide LIST pace is not over.
 * "notice": a NOTICE that says why and an empty 323, as ergo answers in the first
 * minute after connecting.
 * "stall": 321 and the first half of the rows (rounded up), then nothing, like a link
 * that hangs in the middle of a long list.
 */
export const LIST_FAILURES = ["refuse", "notice", "stall"] as const;
/** How often a paced LIST (see listRate) sends its next chunk. */
const LIST_TICK_MS = 100;
export type ListFailure = (typeof LIST_FAILURES)[number];

/** The text of each numeric that refuses a nick, as Solanum and ergo word it. */
const NICK_REFUSALS: Record<string, string> = {
  "432": "Erroneous nickname",
  "433": "Nickname is already in use",
  "436": "Nickname collision KILL",
  "437": "Nick/channel is temporarily unavailable",
};

export class FakeIrcd {
  readonly network: string;
  /** See FakeIrcdOptions.casemapping. Tests may change it; new clients see the change. */
  casemapping: Casemapping | null;
  readonly host: string;
  /** The port it listens on (useful with `port: 0`). */
  port = 0;
  /** With `tls`: the cert to trust, for example NODE_EXTRA_CA_CERTS=<certPath> honk. */
  certPath: string | null = null;
  /** With `tls`: the SHA-256 fingerprint of the cert, for "tlsFingerprint" in honk's config. */
  certFingerprint: string | null = null;
  /** With `tls`: the SNI of each TLS handshake, in order, false for one with none. */
  readonly servernames: (string | false)[] = [];
  /** Every line clients sent, oldest first. */
  readonly received: ReceivedLine[] = [];
  /** Milliseconds to wait before answering a new connection. */
  acceptDelayMs: number;
  /** SASL logins fail with 904 while this is true. */
  rejectSasl = false;
  /** CHATHISTORY gets a FAIL and no batch while this is true. */
  failHistory = false;
  /** While set, echo-message echoes wait in heldEchoes until releaseEchoes(). */
  holdEchoes = false;
  private heldEchoes: (() => void)[] = [];
  /** Lowercase targets whose CHATHISTORY gets a FAIL and no batch, as failHistory does. */
  readonly failHistoryIn = new Set<string>();
  /** CHATHISTORY TARGETS gets a FAIL and no batch while this is true. */
  failTargets = false;
  /** Lowercase nicks or channels that CHATHISTORY TARGETS leaves out, as a server may (ircv3-specifications#604). */
  readonly hiddenTargets = new Set<string>();
  /** Lowercase targets whose CHATHISTORY gets no reply until releaseHistory(). */
  readonly holdHistoryIn = new Set<string>();
  private heldHistory: (() => void)[] = [];
  /** CHATHISTORY subcommands, such as "BEFORE", that get no reply at all, like a lost line. */
  readonly ignoreHistory = new Set<string>();
  /**
   * Offer labeled-response, so CHATHISTORY's reply carries the request's label. Set it
   * before a client connects: CAP LS reads it.
   */
  labeledResponse = true;
  /** Offer draft/read-marker. Set it before a client connects: CAP LS reads it. */
  readMarkerCap = true;
  /** MARKREAD from clients is dropped without a reply while this is true, like a lost line. */
  ignoreMarkRead = false;
  /** MARKREAD from clients gets "FAIL MARKREAD INTERNAL_ERROR" while this is true, like a soju database error. */
  failMarkRead = false;
  /**
   * Send SAFERATE in 005, like ergo and soju: a client may send without a rate limit.
   * Set it to false before a client connects to test honk's pacing.
   */
  safeRate = true;
  /** A topic reply (332) comes without its 333 (who set it) while this is true, as RFC 2812 allows. */
  omitTopicWho = false;
  /** The MOTD lines, sent at login and for MOTD. null: none (422). */
  motd: string[] | null;
  /** PINGs get no PONG while this is true. The test answers them with sendRaw, in the order it wants. */
  ignorePings = false;
  /** Caps CAP LS offers but a CAP REQ that asks for one of them gets NAK, like a cap off by policy. */
  readonly refusedCaps = new Set<string>();
  /** Folded nicks NICK refuses, with the numeric: "432", "433", "436" or "437" (see NICK_REFUSALS). */
  readonly refusedNicks = new Map<string, string>();
  /** Like refusedNicks, but only before registration: the nick is free right after the 001. */
  readonly refusedAtLogin = new Map<string, string>();
  /**
   * Act as a bouncer such as soju: BOUNCER_NETID in 005, and after the MOTD a JOIN (with
   * NAMES) for each of `replayChannels`, as soju replays the channels it stayed in.
   */
  bouncerNetId: string | null = null;
  replayChannels: string[] = [];
  /**
   * Act as soju after a login: send the client its real name in a SETNAME after the 005,
   * whatever USER said. Null: none.
   */
  loginRealname: string | null = null;
  /** CHANMODES in 005, such as libera's "eIbq,k,flj,CFLMPQScgimnprstuz". Null: none sent. */
  chanmodes: string | null = null;
  /** CLIENTTAGDENY in 005, such as "*" or "*,-typing". Null: none sent. */
  clientTagDeny: string | null = null;
  /** CHANLIMIT in 005, such as "#:1": honk sends no JOIN past it. Null: none sent. */
  chanlimit: string | null = null;
  /** False: the welcome sends no 005, and a test sends its own with sendRaw. */
  sendIsupport = true;
  /** CHATHISTORY in 005: the most lines one reply holds. Replies hold at most this many. */
  chathistoryLimit = 200;
  /**
   * MONITOR in 005: the most nicks one client may monitor. Infinity sends "MONITOR" with
   * no value (no limit). null: no MONITOR, and the command gets 421. Set it before a
   * client connects.
   */
  monitorLimit: number | null = null;
  /**
   * SILENCE in 005: the most masks one client may silence, which then accepts SILENCE
   * and keeps its masks in `silenced`, without acting on them. null: no SILENCE, and the
   * command gets 421. Set it before a client connects.
   */
  silenceLimit: number | null = null;
  /** The masks clients added with SILENCE +mask and did not remove, as sent. */
  readonly silenced = new Set<string>();
  /** KNOCK in 005, and the KNOCK command. False: no KNOCK, and the command gets 421. */
  knock = true;
  /**
   * WHOX in 005: a WHO with "%fields,token" gets a 354 per row with the fields of
   * "%tcuhnfar". False: no WHOX, and such a WHO gets 352 rows. Set it before a client connects.
   */
  whox = false;
  /** BOT=B in 005: the nicks of `bots` get a B in their WHO flags. Set it before a client connects. */
  botMode = false;
  /** Nicks that are bots: with botMode, their WHO flags have a B. */
  readonly bots = new Set<string>();
  /** The OPER blocks: name -> password. OPER with them gets 381, a wrong password 464, another name 491. */
  readonly opers = new Map<string, string>([["admin", "correct horse"]]);
  /** CAP gets 421 (unknown command) while this is true, like a server from before IRCv3. */
  rejectCap = false;
  /**
   * Capabilities CAP LS leaves out, such as "echo-message" for a server without it. Set
   * it before a client connects.
   */
  readonly withheldCaps = new Set<string>();
  /**
   * The value of draft/multiline in CAP LS, as ergo's default. maxLines undefined leaves
   * max-lines out. Set it before a client connects. A batch over a limit gets FAIL BATCH.
   */
  multiline: { maxBytes: number; maxLines?: number } = { maxBytes: 4096, maxLines: 100 };
  /** Capabilities CAP LS offers on top of its own, such as "sts=port=6697". */
  readonly extraCaps: string[] = [];
  /** LIST answers with 321 and 323 and no channels while this is true, like an empty network. */
  emptyList = false;
  /**
   * Channels per second a LIST sends, like a real network that sends a big list slowly;
   * 0 sends it all at once. At 10000, a list of 50,000 channels takes 5 seconds.
   */
  listRate = 0;
  /** How long a fake user takes to answer a CTCP query (see answerCtcp), so /ping shows a round trip. */
  ctcpDelayMs = 0;
  /**
   * The value of the draft/account-registration cap, such as "email-required", or "" for
   * none. null: the cap is not offered, and REGISTER and VERIFY get 421. Set it before a
   * client connects. See onRegister.
   */
  accountRegistration: string | null = null;
  /**
   * The accounts made with REGISTER, by folded name. SASL PLAIN to one of them needs
   * its password. An account with a `code` waits for VERIFY.
   */
  readonly accounts = new Map<string, { name: string; password: string; code: string | null }>();
  /** The code REGISTER with an email "sends", which VERIFY then needs. */
  verifyCode = "39281";
  /** How the next `left` LISTs fail. See failList. */
  private listFailure: { how: ListFailure; left: number } | null = null;

  private server: Server | null = null;
  /**
   * With `tls`: the listener that speaks TLS, on a free port. The public port forwards to it,
   * because Bun can't start TLS on a socket a plain server accepted.
   */
  private tlsServer: TlsServer | null = null;
  private tlsPort = 0;
  private tlsCert: { cert: string; key: string; dir: string } | null = null;
  private clients = new Set<Client>();
  /** Every TCP socket, also ones still waiting out `acceptDelayMs`, so stop() can close them. */
  private sockets = new Set<Socket>();
  private channels = new Map<string, Channel>();
  private history: StoredMessage[] = [];
  private banned = new Set<string>();
  private silent = new Set<string>();
  private moderated = new Set<string>();
  /** Channels whose PART the server drops: the client stays in, and gets no reply. */
  private partIgnored = new Set<string>();
  private forwards = new Map<string, string>();
  /** Nicks NICK gets 437 for, like a network that holds a nick for a while after its user leaves. */
  private held = new Set<string>();
  /** Away messages by folded nick (see lower). */
  private away = new Map<string, string>();
  /** More WHOIS lines per nick, such as "671 :is using a secure connection" (see setWhoisLines). */
  private whoisLines = new Map<string, string[]>();
  /** When each fake user that quit left, newest first, by folded nick: WHOWAS answers with them. */
  private gone = new Map<string, { nick: string; at: number }[]>();
  /**
   * The fake users online, by folded nick. A fake user is online from the time it first
   * shows up (in a channel, or as the sender of a line) until it quits. A client is
   * online while it is connected. MONITOR reports both.
   */
  private present = new Set<string>();
  /**
   * Read markers (draft/read-marker) in ms, by folded target. Shared by every client,
   * like one bouncer user's clients: one reads #honk, the others hear about it.
   */
  private readMarkers = new Map<string, number>();
  private defaultUsers: string[];
  private logFn: (line: string) => void;
  private nextClientId = 1;
  private nextMsgId = 1;
  private nextBatch = 1;
  private waiters: { match: (l: ReceivedLine) => boolean; resolve: (l: ReceivedLine) => void }[] =
    [];

  /** A nick or channel name folded with this server's CASEMAPPING, for use as a map key. */
  private lower(name: string): string {
    return nameKey(name, this.casemapping ?? DEFAULT_CASEMAPPING);
  }

  private constructor(opts: FakeIrcdOptions) {
    this.network = opts.network ?? "FakeNet";
    this.motd = [`This is ${this.network}, a fake IRC server for testing honk.`];
    this.casemapping = opts.casemapping ?? "ascii";
    this.host = opts.host ?? "127.0.0.1";
    this.defaultUsers = opts.defaultUsers ?? ["@alice", "+bob", "carol"];
    this.logFn = opts.log ?? (() => {});
    this.acceptDelayMs = opts.acceptDelayMs ?? 0;
  }

  static async start(opts: FakeIrcdOptions = {}): Promise<FakeIrcd> {
    const irc = new FakeIrcd(opts);
    if (opts.tls) {
      const made = makeCert(opts.certName);
      irc.tlsCert = made;
      irc.certPath = made.certPath;
      irc.certFingerprint = new X509Certificate(made.cert).fingerprint256;
      // Asks for a client certificate, for SASL EXTERNAL, but takes any or none.
      const inner = createTlsServer({ cert: made.cert, key: made.key, requestCert: true, rejectUnauthorized: false }, (sock) =>
        irc.attach(sock),
      );
      inner.on("tlsClientError", () => {});
      inner.on("secureConnection", (sock) => irc.servernames.push(sock.servername ?? false));
      irc.tlsServer = inner;
      await new Promise<void>((resolve) => inner.listen(0, "127.0.0.1", () => resolve()));
      const innerAddr = inner.address();
      irc.tlsPort = typeof innerAddr === "object" && innerAddr ? innerAddr.port : 0;
    }
    const server = createServer((sock) => irc.accept(sock));
    irc.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(opts.port ?? 0, irc.host, () => resolve());
    });
    const addr = server.address();
    irc.port = typeof addr === "object" && addr ? addr.port : 0;
    irc.log(`-- ${irc.network} listening on ${irc.host}:${irc.port}${opts.tls ? " (TLS)" : ""}`);
    return irc;
  }

  async stop(): Promise<void> {
    for (const c of this.clients) c.sock.destroy();
    for (const s of this.sockets) s.destroy();
    this.clients.clear();
    this.sockets.clear();
    for (const srv of [this.server, this.tlsServer]) {
      if (srv) await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
    this.server = null;
    this.tlsServer = null;
    if (this.tlsCert) rmSync(this.tlsCert.dir, { recursive: true, force: true });
  }

  // ---- What tests and the control port use ----

  clientList(): ClientInfo[] {
    return [...this.clients].map((c) => ({
      id: c.id,
      nick: c.nick,
      registered: c.registered,
      caps: [...c.caps],
      channels: [...this.channels.values()]
        .filter((ch) => c.nick && ch.members.get(this.lower(c.nick))?.client === c)
        .map((ch) => ch.name),
      account: c.account,
    }));
  }

  /** The channels and their members, such as { "#honk": ["@alice", "+bob", "goose"] }. */
  channelList(): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const ch of this.channels.values()) out[ch.name] = this.names(ch);
    return out;
  }

  /**
   * Resolves once the clients have nothing left to send: use it to check that honk did
   * not do something, in place of a sleep.
   *
   * One round sends a PING to each registered client and waits for each PONG. A client
   * reads in order, so its PONG comes after it handled every line sent before. But honk
   * sends PONG at once, ahead of the lines in its send queue (sendQueue.ts), and a line
   * it sends can bring a reply that makes it send more. So the rounds go on until one
   * brings nothing but its PONGs. A queue waiting for its window sends a marker PING,
   * so it shows up too. Not covered: lines that wait for a honk timer, such as the rate
   * limit without SAFERATE (see safeRate) or a /delay.
   *
   *   m.handleInput("/msg alice two");
   *   await irc.synced();
   *   expect(sent("PRIVMSG")).toHaveLength(1);
   *
   * Throws with no registered client: nothing to wait for, so the check after it would
   * prove nothing.
   */
  async synced(): Promise<void> {
    for (let round = 0; round < 20; round++) {
      const token = `synced-${++this.syncs}`;
      const clients = [...this.clients].filter((c) => c.registered && !c.sock.destroyed && !c.sock.readableEnded);
      if (clients.length === 0) throw new Error("fakeircd: synced() with no registered client");
      const from = this.received.length;
      const pongs = clients.map((c) => this.pongFrom(c, token));
      for (const c of clients) this.sendRaw(`PING :${token}`, c.id);
      await Promise.all(pongs);
      if (!this.received.slice(from).some((l) => l.command !== "PONG")) return;
    }
    throw new Error("fakeircd: synced(): the clients still send after 20 rounds");
  }

  private async pongFrom(c: Client, token: string): Promise<void> {
    try {
      await this.waitFor((l) => l.client === c.id && l.command === "PONG" && l.params.at(-1) === token, 5000);
    } catch {
      throw new Error(`fakeircd: synced() got no PONG from client ${c.id} (${c.nick})`);
    }
  }
  private syncs = 0;

  /** Resolves with the next line a client sends that matches. Rejects after `timeoutMs`. */
  waitFor(match: (l: ReceivedLine) => boolean, timeoutMs = 2000): Promise<ReceivedLine> {
    return new Promise((resolve, reject) => {
      const waiter = { match, resolve };
      this.waiters.push(waiter);
      setTimeout(() => {
        const i = this.waiters.indexOf(waiter);
        if (i === -1) return;
        this.waiters.splice(i, 1);
        reject(new Error(`fakeircd: no matching line within ${timeoutMs}ms`));
      }, timeoutMs);
    });
  }

  /** A fake user (or any nick) speaks in a channel or to a client. `ctcp` wraps it, as in "VERSION". */
  say(
    from: string,
    target: string,
    text: string,
    opts: { notice?: boolean; ctcp?: string } = {},
  ): void {
    const command = opts.notice ? "NOTICE" : "PRIVMSG";
    if (!this.clientByNick(from)) this.setPresent(from, true);
    const body = opts.ctcp ? `\x01${opts.ctcp}${text ? ` ${text}` : ""}\x01` : text;
    if (isChannel(target)) {
      const ch = this.ensureChannel(target);
      if (!ch.members.has(this.lower(from))) this.addMember(ch, from, "");
      this.deliver(from, command, ch.name, body, null);
    } else {
      this.deliver(from, command, target, body, null);
    }
  }

  /**
   * Sets the read marker for a target, as another client of yours would. Clients with
   * draft/read-marker hear about it.
   */
  setReadMarker(target: string, ms: number): void {
    this.readMarkers.set(this.lower(target), ms);
    for (const c of this.clients) this.sendMarkRead(c, target);
  }

  /**
   * The server's clock, for every server time it sends or stores. A test sets it to put
   * many messages in one millisecond.
   */
  now: Clock["now"] = systemClock.now;

  /** The server time, in ms, of the stored message with this text, or undefined. */
  storedTime(text: string): number | undefined {
    return this.history.find((m) => m.text === text)?.time;
  }

  /** The read marker for a target in ms, or undefined if nobody set one. */
  readMarker(target: string): number | undefined {
    return this.readMarkers.get(this.lower(target));
  }

  /** A fake user joins a channel. */
  join(nick: string, channel: string, prefix = ""): void {
    const ch = this.ensureChannel(channel);
    if (ch.members.has(this.lower(nick))) return;
    this.addMember(ch, nick, prefix);
    this.channelEvent(ch, nick, `JOIN ${ch.name}`);
  }

  /** Sends `event`, such as "PART #honk :bye", by `nick` to the members of `ch`, and keeps it. */
  private channelEvent(ch: Channel, nick: string, event: string): void {
    this.toMembers(ch, `:${hostmask(nick)} ${event}`, undefined, this.storeEvent(nick, [ch.name], event));
  }

  /**
   * Keeps an Event, such as "PART #honk :bye", in the history of each of `channels`, as
   * Ergo does. Returns the tags for the live line: the same msgid and time.
   */
  private storeEvent(nick: string, channels: string[], event: string): { msgid: string; time: string } {
    const time = this.now();
    const msgid = `m${this.nextMsgId++}`;
    for (const target of channels) {
      this.history.push({ time, msgid, from: nick, command: "EVENT", target, text: event });
    }
    return { msgid, time: new Date(time).toISOString() };
  }

  part(nick: string, channel: string, reason = ""): void {
    const ch = this.channels.get(this.lower(channel));
    const m = ch?.members.get(this.lower(nick));
    if (!ch || !m) return;
    this.channelEvent(ch, m.nick, `PART ${ch.name}${reason ? ` :${reason}` : ""}`);
    ch.members.delete(this.lower(nick));
  }

  /**
   * Renames a channel (IRCv3 draft/channel-rename). Clients with the cap get RENAME;
   * others get PART of the old name followed by JOIN of the new one.
   */
  renameChannel(oldName: string, newName: string, reason = "", by?: string): void {
    const oldKey = this.lower(oldName);
    const ch = this.channels.get(oldKey);
    if (!ch) throw new Error(`no channel ${oldName}`);
    const prevName = ch.name;
    const newKey = this.lower(newName);
    // A real server refuses it (ERR_CHANNAME_INUSE).
    if (newKey !== oldKey && this.channels.has(newKey)) throw new Error(`${newName} exists`);
    this.channels.delete(oldKey);
    ch.name = newName;
    this.channels.set(newKey, ch);
    if (oldKey !== newKey && this.readMarkers.has(oldKey)) {
      this.readMarkers.set(newKey, this.readMarkers.get(oldKey)!);
      this.readMarkers.delete(oldKey);
    }
    for (const h of this.history) {
      if (this.lower(h.target) === oldKey) h.target = newName;
    }
    const source = by ? hostmask(by) : SERVER_NAME;
    const tags = this.storeEvent(by ?? SERVER_NAME, [newName], `RENAME ${prevName} ${newName} :${reason}`);
    for (const m of ch.members.values()) {
      const c = m.client;
      if (!c) continue;
      if (c.caps.has("draft/channel-rename")) {
        this.send(c, `:${source} RENAME ${prevName} ${newName} :${reason}`, tags);
      } else {
        this.send(c, `:${hostmask(c.nick!)} PART ${prevName} :Channel renamed to ${newName}`);
        this.send(c, `:${hostmask(c.nick!)} JOIN ${newName}`);
        if (ch.topic) this.sendTopic(c, ch);
        this.sendNames(c, ch);
      }
    }
  }

  /** A fake user, or a client by nick, quits the network. A client's connection is closed. */
  quit(nick: string, reason = "Quit"): void {
    const client = this.clientByNick(nick);
    if (client) {
      this.dropClient(client, reason);
      return;
    }
    // Like Solanum, MONITOR hears of it before the channels do.
    this.setPresent(nick, false);
    this.gone.set(this.lower(nick), [{ nick, at: this.now() }, ...(this.gone.get(this.lower(nick)) ?? [])]);
    const event = `QUIT :${reason}`;
    this.leaveAll(nick, `:${hostmask(nick)} ${event}`, undefined, this.storeEvent(nick, this.channelsOf(nick), event));
  }

  /** A fake user that quit comes back online, in no channel. Clients that MONITOR it hear so. */
  back(nick: string): void {
    this.setPresent(nick, true);
  }

  /** The names of the channels `nick` is in. */
  private channelsOf(nick: string): string[] {
    return [...this.channels.values()].filter((ch) => ch.members.has(this.lower(nick))).map((ch) => ch.name);
  }

  /** A fake user changes nick. */
  renick(from: string, to: string): void {
    if (this.clientByNick(from))
      throw new Error(`fakeircd: ${from} is a client; it changes its own nick`);
    // Like Solanum: MONITOR hears "from" went offline before the channels hear the NICK.
    // A change of case only is the same nick: it stays online.
    const recased = this.lower(from) === this.lower(to);
    if (!recased) this.setPresent(from, false);
    const event = `NICK :${to}`;
    const line = `:${hostmask(from)} ${event}`;
    const tags = this.storeEvent(from, this.channelsOf(from), event);
    const told = new Set<Client>();
    for (const ch of this.channels.values()) {
      const m = ch.members.get(this.lower(from));
      if (!m) continue;
      ch.members.delete(this.lower(from));
      ch.members.set(this.lower(to), { ...m, nick: to });
      for (const other of ch.members.values()) if (other.client) told.add(other.client);
    }
    for (const c of told) this.send(c, line, tags);
    if (!recased) this.setPresent(to, true);
  }

  kick(by: string, channel: string, nick: string, reason = ""): void {
    const ch = this.channels.get(this.lower(channel));
    const m = ch?.members.get(this.lower(nick));
    if (!ch || !m) return;
    this.channelEvent(ch, by, `KICK ${ch.name} ${m.nick} :${reason || by}`);
    ch.members.delete(this.lower(nick));
  }

  setTopic(channel: string, text: string, by = "alice"): void {
    const ch = this.ensureChannel(channel);
    ch.topic = text;
    ch.topicBy = by;
    this.channelEvent(ch, by, `TOPIC ${ch.name} :${text}`);
  }

  /** Replaces the fake users of a channel, such as ["@alice", "dave"]. Clients stay. */
  setUsers(channel: string, users: string[]): void {
    const ch = this.ensureChannel(channel);
    for (const [key, m] of ch.members) if (!m.client) ch.members.delete(key);
    for (const u of users) {
      const prefix = PREFIXES.includes(u[0]!) ? u[0]! : "";
      this.addMember(ch, u.slice(prefix.length), prefix);
    }
  }

  /** JOIN gets 475 without this key. null removes it. */
  setKey(channel: string, key: string | null): void {
    this.ensureChannel(channel).key = key;
  }

  /**
   * Marks a nick away: messages to it get 301, and WHOIS and WHO show it. null comes
   * back. Clients with away-notify in a channel with the nick get its AWAY.
   */
  setAway(nick: string, text: string | null): void {
    if ((text ?? undefined) === this.away.get(this.lower(nick))) return;
    if (text) this.away.set(this.lower(nick), text);
    else this.away.delete(this.lower(nick));
    const told = new Set<Client>();
    for (const ch of this.channels.values()) {
      if (!ch.members.has(this.lower(nick))) continue;
      for (const m of ch.members.values()) if (m.client?.caps.has("away-notify") && this.lower(m.nick) !== this.lower(nick)) told.add(m.client);
    }
    const line = text ? `:${hostmask(nick)} AWAY :${text}` : `:${hostmask(nick)} AWAY`;
    for (const c of told) this.send(c, line);
  }

  /**
   * WHOIS `nick` also sends these lines before its 318, in this order. Each is a numeric
   * and its params after the nick, as "330 aliceacct :is logged in as". An empty list
   * takes them away.
   */
  setWhoisLines(nick: string, lines: string[]): void {
    if (lines.length) this.whoisLines.set(this.lower(nick), lines);
    else this.whoisLines.delete(this.lower(nick));
  }

  /** A nick's away text, or undefined when it is not away. */
  awayOf(nick: string): string | undefined {
    return this.away.get(this.lower(nick));
  }

  /** NICK `nick` gets 437 (temporarily unavailable). */
  holdNick(nick: string): void {
    this.held.add(this.lower(nick));
  }

  /** ChanServ gives `nick` ops in `channel`, so its MODE, KICK and INVITE work. */
  op(channel: string, nick: string): void {
    const ch = this.channels.get(this.lower(channel));
    const m = ch?.members.get(this.lower(nick));
    if (!ch || !m) return;
    m.prefix = "@";
    this.channelEvent(ch, "ChanServ", `MODE ${ch.name} +o ${m.nick}`);
  }

  /** JOIN gets 474 (banned). */
  ban(channel: string): void {
    this.banned.add(this.lower(channel));
  }
  unban(channel: string): void {
    this.banned.delete(this.lower(channel));
  }
  /** +m: a PRIVMSG or TAGMSG of a client to the channel gets 404. */
  moderate(channel: string): void {
    this.moderated.add(this.lower(channel));
  }
  /** JOIN gets no reply at all. */
  silence(channel: string): void {
    this.silent.add(this.lower(channel));
  }
  unsilence(channel: string): void {
    this.silent.delete(this.lower(channel));
  }
  /** PART gets no reply at all, and the client stays in the channel. */
  ignorePart(channel: string): void {
    this.partIgnored.add(this.lower(channel));
  }
  unignorePart(channel: string): void {
    this.partIgnored.delete(this.lower(channel));
  }
  /** JOIN `from` gets 470 and lands in `to`. null removes it. */
  forward(from: string, to: string | null): void {
    if (to) this.forwards.set(this.lower(from), to);
    else this.forwards.delete(this.lower(from));
  }

  /**
   * The next `times` LISTs fail as `how` says (see LIST_FAILURES); then LIST works
   * again. null forgets the failures still to come.
   */
  failList(how: ListFailure | null, times = 1): void {
    this.listFailure = how && times > 0 ? { how, left: times } : null;
  }

  /**
   * Adds `count` channels for LIST, such as "#chan1" to "#chan5000", that no client is
   * in. Channel n has the topic "Topic of #chan<n>" and (n mod 50) + 1 fake users,
   * named user1, user2 and so on, so those nicks are taken.
   */
  addChannels(count: number, prefix = "#chan"): void {
    for (let n = 1; n <= count; n++) {
      const name = `${prefix}${n}`;
      const ch = this.addChannel(name);
      ch.topic = `Topic of ${name}`;
      ch.topicBy = "user1";
      for (let u = 1; u <= (n % 50) + 1; u++) this.addMember(ch, `user${u}`, "");
    }
  }

  /**
   * Adds `count` made-up older lines to a channel's history, before everything stored,
   * one minute apart. CHATHISTORY serves them like real ones.
   */
  fillHistory(channel: string, count: number): void {
    const ch = this.ensureChannel(channel);
    const oldest =
      this.history.find((m) => this.lower(m.target) === this.lower(ch.name))?.time ?? this.now();
    const lines: StoredMessage[] = [];
    for (let i = count; i >= 1; i--) {
      const from = FILLER_NICKS[i % FILLER_NICKS.length]!;
      lines.push({
        time: oldest - i * 60_000,
        msgid: `fill${this.nextMsgId++}`,
        from,
        command: "PRIVMSG",
        target: ch.name,
        text: `older line ${count - i + 1} of ${count}`,
      });
    }
    this.history = [...lines, ...this.history];
  }

  /**
   * Sends a raw line to every registered client, or one. "$NICK" becomes the client's
   * nick. Tags the line starts with replace the server's own, but only those the client
   * asked for go out, as from a real server (batch, time, msgid, label):
   * "@time=2026-11-27T21:35:07.000Z :alice!a@h PRIVMSG #honk :lol".
   */
  sendRaw(line: string, clientId?: number): number {
    let n = 0;
    for (const c of this.clients) {
      if (!c.registered || (clientId !== undefined && c.id !== clientId)) continue;
      const out = line.replaceAll("$NICK", c.nick ?? "*");
      if (!out.startsWith("@")) {
        this.send(c, out);
      } else {
        const space = out.indexOf(" ");
        const tags: Record<string, string> = {};
        for (const tag of out.slice(1, space).split(";")) {
          const [key = "", ...value] = tag.split("=");
          tags[key] = value.join("=");
        }
        this.send(c, out.slice(space + 1), tags);
      }
      n++;
    }
    return n;
  }

  /** Writes bytes as they are to every registered client, such as a Latin-1 line: "...\r\n" included. */
  sendBytes(bytes: Uint8Array): void {
    for (const c of this.clients) if (c.registered && !c.sock.destroyed) c.sock.write(bytes);
  }

  /** Closes client connections without a QUIT, like a dropped link. All clients if no id. */
  drop(clientId?: number): number {
    let n = 0;
    for (const c of [...this.clients]) {
      if (clientId !== undefined && c.id !== clientId) continue;
      this.log(`[${c.id}] -- dropped`);
      // end() first: it sends the FIN, and destroy() runs once the FIN is out. A bare
      // destroy() (Bun 1.4.5 on macOS) sometimes sends neither a FIN nor an RST, so the
      // client never sees the link drop and the test times out (#470).
      const sock = c.sock;
      sock.end(() => sock.destroy());
      n++;
    }
    return n;
  }

  // ---- Connections ----

  private accept(raw: Socket): void {
    raw.on("error", () => {});
    this.sockets.add(raw);
    raw.on("close", () => this.sockets.delete(raw));
    if (this.acceptDelayMs > 0) {
      raw.pause();
      this.log(`-- accepted, answering in ${this.acceptDelayMs}ms`);
      setTimeout(() => {
        if (raw.destroyed) return;
        this.handOff(raw);
      }, this.acceptDelayMs);
    } else {
      this.handOff(raw);
    }
  }

  /** Plain: serve the socket here. TLS: pipe it to the TLS listener, which serves it. */
  private handOff(raw: Socket): void {
    if (!this.tlsServer) {
      raw.resume();
      this.attach(raw);
      return;
    }
    const inner = netConnect(this.tlsPort, "127.0.0.1");
    this.sockets.add(inner);
    inner.on("close", () => {
      this.sockets.delete(inner);
      raw.destroy();
    });
    inner.on("error", () => raw.destroy());
    raw.on("close", () => inner.destroy());
    raw.pipe(inner);
    inner.pipe(raw);
    raw.resume();
  }

  private attach(sock: Socket): void {
    sock.on("error", () => {});
    const c: Client = {
      id: this.nextClientId++,
      sock,
      nick: null,
      user: null,
      registered: false,
      capNegotiating: false,
      caps: new Set(),
      saslPending: null,
      account: null,
      monitors: new Map(),
      preAway: null,
      batch: null,
      userModes: "",
    };
    this.clients.add(c);
    this.log(`[${c.id}] -- connected`);
    const lines = new LineSplitter((line) => this.onLine(c, line));
    sock.on("data", (data: Buffer) => lines.push(data));
    const gone = () => this.forget(c, "Connection closed");
    sock.on("close", gone);
    sock.on("error", gone);
  }

  /** Removes a client from the network and tells the channels it shared. Runs once. */
  private forget(c: Client, reason: string): void {
    if (!this.clients.delete(c)) return;
    this.log(`[${c.id}] -- gone (${c.nick ?? "no nick"}): ${reason}`);
    if (c.nick && c.registered) {
      // A new connection starts not away.
      this.setAway(c.nick, null);
      this.leaveAll(c.nick, `:${hostmask(c.nick)} QUIT :${reason}`, c);
      this.tellMonitors(c.nick);
    }
  }

  /**
   * Closes a client's link with an ERROR line. Like a real server, the nick is free at
   * once, not when the socket finishes closing, so a quick reconnect can take it back.
   */
  private dropClient(c: Client, reason: string): void {
    this.send(c, `ERROR :Closing link (${reason})`);
    c.sock.end();
    this.forget(c, reason);
  }

  private log(line: string): void {
    this.logFn(line);
  }

  private send(c: Client, line: string, tags: Record<string, string> = {}): void {
    const all: Record<string, string> = {};
    if (tags.batch && c.caps.has("batch")) all.batch = tags.batch;
    if (c.caps.has("server-time")) all.time = tags.time ?? new Date(this.now()).toISOString();
    if (tags.msgid && c.caps.has("message-tags")) all.msgid = tags.msgid;
    // The bot tag of IRCv3 bot-mode, on a line from a bot.
    if ("bot" in tags && c.caps.has("message-tags")) all.bot = "";
    if (tags.label && c.caps.has("labeled-response")) all.label = tags.label;
    if ("draft/multiline-concat" in tags && c.caps.has("draft/multiline")) all["draft/multiline-concat"] = "";
    // Client-only tags, such as +typing, pass through to a client with message-tags.
    for (const [k, v] of Object.entries(tags)) if (k.startsWith("+") && c.caps.has("message-tags")) all[k] = v;
    const tagStr = Object.entries(all)
      .map(([k, v]) => (v ? `${k}=${v}` : k))
      .join(";");
    const out = tagStr ? `@${tagStr} ${line}` : line;
    this.log(`[${c.id}] >> ${out}`);
    if (!c.sock.destroyed) c.sock.write(out + "\r\n");
  }

  private reply(c: Client, numeric: string, rest: string): void {
    this.send(c, `:${SERVER_NAME} ${numeric} ${c.nick ?? "*"} ${rest}`);
  }

  private clientByNick(nick: string): Client | undefined {
    for (const c of this.clients) if (c.nick && this.lower(c.nick) === this.lower(nick)) return c;
    return undefined;
  }

  private nickTaken(nick: string, except: Client): boolean {
    const c = this.clientByNick(nick);
    return (c !== undefined && c !== except) || this.isFakeUser(nick);
  }

  // ---- Channels ----

  /** A new channel with no members and no topic. */
  private addChannel(name: string): Channel {
    const ch: Channel = { name, topic: "", topicBy: "", key: null, members: new Map(), lists: new Map() };
    this.channels.set(this.lower(name), ch);
    return ch;
  }

  private ensureChannel(name: string): Channel {
    let ch = this.channels.get(this.lower(name));
    if (!ch) {
      ch = this.addChannel(name);
      for (const u of this.defaultUsers) {
        const prefix = PREFIXES.includes(u[0]!) ? u[0]! : "";
        this.addMember(ch, u.slice(prefix.length), prefix);
      }
    }
    return ch;
  }

  private addMember(ch: Channel, nick: string, prefix: string, client?: Client): void {
    ch.members.set(this.lower(nick), { nick, prefix, client });
    if (!client) this.setPresent(nick, true);
  }

  private names(ch: Channel): string[] {
    const rank = (p: string) => (p ? PREFIXES.indexOf(p) : PREFIXES.length);
    return [...ch.members.values()]
      .sort((a, b) => rank(a.prefix) - rank(b.prefix) || a.nick.localeCompare(b.nick))
      .map((m) => m.prefix + m.nick);
  }

  private toMembers(
    ch: Channel,
    line: string,
    except?: Client,
    tags?: Record<string, string>,
  ): void {
    for (const m of ch.members.values()) {
      if (m.client && m.client !== except) this.send(m.client, line, tags);
    }
  }

  /** Removes a nick from every channel and tells everyone who shared one. */
  private leaveAll(nick: string, line: string, except?: Client, tags?: Record<string, string>): void {
    const told = new Set<Client>();
    for (const ch of this.channels.values()) {
      if (!ch.members.delete(this.lower(nick))) continue;
      for (const m of ch.members.values()) if (m.client && m.client !== except) told.add(m.client);
    }
    for (const c of told) this.send(c, line, tags);
  }

  /**
   * Delivers a PRIVMSG or NOTICE, stores it for CHATHISTORY, and echoes it to `sender`.
   * With `parts` it is a draft/multiline message, and `text` is its lines joined.
   */
  private deliver(
    from: string,
    command: "PRIVMSG" | "NOTICE",
    target: string,
    text: string,
    sender: Client | null,
    parts?: MultilinePart[],
  ): void {
    const msg: StoredMessage = {
      time: this.now(),
      msgid: `m${this.nextMsgId++}`,
      from,
      command,
      target,
      text,
      ...(parts && { lines: parts }),
    };
    this.history.push(msg);
    const to = (c: Client) => this.sendMessage(c, msg);
    if (isChannel(target)) {
      const ch = this.channels.get(this.lower(target));
      for (const m of ch?.members.values() ?? []) if (m.client && m.client !== sender) to(m.client);
    } else {
      const c = this.clientByNick(target);
      if (c && c !== sender) to(c);
    }
    if (sender?.caps.has("echo-message")) {
      if (this.holdEchoes) this.heldEchoes.push(() => to(sender));
      else to(sender);
    }
  }

  /**
   * Sends one stored message to a client, inside History batch `batch` if given. A
   * draft/multiline message goes as a batch, with the msgid on its BATCH line as ergo
   * does, or as plain lines to a client without the cap.
   */
  private sendMessage(c: Client, m: StoredMessage, batch?: string): void {
    const tags = { time: new Date(m.time).toISOString(), msgid: m.msgid, ...(batch && { batch }) };
    const prefix = `:${hostmask(m.from)} ${m.command} ${m.target} :`;
    if (!m.lines) return this.send(c, prefix + m.text, tags);
    if (!c.caps.has("draft/multiline") || !c.caps.has("batch")) {
      m.lines.forEach((p, i) => this.send(c, prefix + p.text, { ...tags, msgid: `${m.msgid}-${i}` }));
      return;
    }
    const ref = `ml${this.nextBatch++}`;
    this.send(c, `:${hostmask(m.from)} BATCH +${ref} draft/multiline ${m.target}`, tags);
    for (const p of m.lines) {
      this.send(c, prefix + p.text, { batch: ref, time: tags.time, ...(p.concat && { "draft/multiline-concat": "" }) });
    }
    this.send(c, `:${SERVER_NAME} BATCH -${ref}`, batch ? { batch } : {});
  }

  /**
   * A line of a client's draft/multiline batch: "BATCH +x draft/multiline #c" opens it,
   * "@batch=x PRIVMSG #c :text" adds a line, "BATCH -x" sends it. As ergo does
   * (irc/commands.go), any other command while it is open, PING too, ends it with
   * FAIL BATCH MULTILINE_INVALID, and so does a line with another batch tag. A
   * PRIVMSG or NOTICE without a batch tag goes out on its own.
   */
  private onBatchLine(c: Client, tags: Record<string, string>, command: string, params: string[]): void {
    const fail = (rest: string) => {
      c.batch = null;
      this.send(c, `:${SERVER_NAME} FAIL BATCH ${rest}`);
    };
    const isMessage = command === "PRIVMSG" || command === "NOTICE";
    const b = c.batch;
    if (!b) {
      if (isMessage) return fail("MULTILINE_INVALID :Incorrect batch tag sent");
      const [ref = "", type, target] = params;
      if (ref.startsWith("-")) return fail("INVALID_PARAMS :Corrupt BATCH");
      if (!ref.startsWith("+") || type !== "draft/multiline" || !target || !c.caps.has("draft/multiline")) {
        return this.unknownCommand(c, "BATCH");
      }
      c.batch = { ref: ref.slice(1), target, command: null, parts: [] };
      return;
    }
    if (command === "BATCH" && params[0] === `-${b.ref}`) {
      c.batch = null;
      return this.endBatch(c, b);
    }
    if (isMessage && tags.batch === undefined) return this.onMessage(c, command, params);
    if (!isMessage) return fail("MULTILINE_INVALID :Command not allowed during a multiline batch");
    if (tags.batch !== b.ref) return fail("MULTILINE_INVALID :Incorrect batch tag sent");
    if (params[0] !== b.target || (b.command && b.command !== command)) b.target = "";
    b.command = command;
    b.parts.push({ text: params[1] ?? "", concat: "draft/multiline-concat" in tags });
  }

  private endBatch(c: Client, b: NonNullable<Client["batch"]>): void {
    const fail = (code: string, rest: string) => this.send(c, `:${SERVER_NAME} FAIL BATCH ${code} ${rest}`);
    if (!b.target || !b.command || b.parts.length === 0) return fail("MULTILINE_INVALID", ":Invalid multiline batch");
    const text = b.parts.map((p, i) => (i === 0 || p.concat ? p.text : "\n" + p.text)).join("");
    const { maxBytes, maxLines } = this.multiline;
    if (maxLines !== undefined && b.parts.length > maxLines) {
      return fail("MULTILINE_MAX_LINES", `${maxLines} :Multiline batch with too many lines`);
    }
    if (Buffer.byteLength(text) > maxBytes) return fail("MULTILINE_MAX_BYTES", `${maxBytes} :Multiline batch too long`);
    this.onMessage(c, b.command as "PRIVMSG" | "NOTICE", [b.target, text], b.parts);
  }

  /** Sends the echoes held by holdEchoes, in order, and stops holding them. */
  releaseEchoes(): void {
    this.holdEchoes = false;
    for (const send of this.heldEchoes.splice(0)) send();
  }

  /** How many echoes holdEchoes is holding. */
  get heldEchoCount(): number {
    return this.heldEchoes.length;
  }

  // ---- Client commands ----

  private onLine(c: Client, raw: string): void {
    this.log(`[${c.id}] << ${raw}`);
    const { tags, command, params } = parseLine(raw);
    const rec: ReceivedLine = { client: c.id, raw, command, params };
    this.received.push(rec);
    for (const w of [...this.waiters]) {
      if (w.match(rec)) {
        this.waiters.splice(this.waiters.indexOf(w), 1);
        w.resolve(rec);
      }
    }

    if (c.batch || command === "BATCH" || (tags.batch !== undefined && (command === "PRIVMSG" || command === "NOTICE"))) {
      return this.onBatchLine(c, tags, command, params);
    }

    const before = ["CAP", "NICK", "USER", "PASS", "AUTHENTICATE", "PING", "PONG", "QUIT"];
    // draft/pre-away: AWAY before registration is kept, and applied by tryRegister.
    const earlyAway = command === "AWAY" && c.caps.has("draft/pre-away");
    if (!c.registered && !before.includes(command) && !earlyAway) {
      return this.reply(c, "451", ":You have not registered");
    }
    switch (command) {
      case "CAP":
        return this.onCap(c, params);
      case "PASS":
        return;
      case "AUTHENTICATE":
        return this.onAuthenticate(c, params[0] ?? "");
      case "NICK":
        return this.onNick(c, params[0] ?? "");
      case "USER":
        c.user = params[0] ?? "user";
        return this.tryRegister(c);
      case "PING":
        if (this.ignorePings) return;
        return this.send(c, `:${SERVER_NAME} PONG ${SERVER_NAME} :${params[0] ?? ""}`);
      case "PONG":
        return;
      case "QUIT":
        return this.dropClient(c, params[0] ?? "Quit");
      case "JOIN":
        return this.onJoin(c, params);
      case "PART":
        return this.onPart(c, params);
      case "PRIVMSG":
      case "NOTICE":
        return this.onMessage(c, command, params);
      case "TAGMSG":
        return this.onTagmsg(c, params[0] ?? "", tags.label);
      case "AWAY":
        // "AWAY :text" sets you away, "AWAY" alone brings you back. Like Ergo, the
        // reply comes before registration too.
        if (!c.registered) c.preAway = params[0] || null;
        else this.setAway(c.nick!, params[0] || null);
        return params[0]
          ? this.reply(c, "306", ":You have been marked as being away")
          : this.reply(c, "305", ":You are no longer marked as being away");
      case "TOPIC":
        return this.onTopic(c, params);
      case "MOTD":
        return this.sendMotd(c);
      case "NAMES": {
        const ch = this.channels.get(this.lower(params[0] ?? ""));
        if (ch) return this.sendNames(c, ch);
        return this.reply(c, "366", `${params[0] ?? "*"} :End of /NAMES list.`);
      }
      case "WHOIS":
        return this.onWhois(c, params[params.length - 1] ?? "");
      case "WHO":
        return this.onWho(c, params[0] ?? "*", params[1]);
      case "WHOWAS":
        return this.onWhowas(c, params[0] ?? "");
      case "MODE":
        return this.onMode(c, params);
      case "KICK":
        return this.onKick(c, params);
      case "INVITE":
        return this.onInviteCommand(c, params);
      case "CHATHISTORY":
        return this.onChathistory(c, params, tags.label);
      case "MARKREAD":
        return this.onMarkRead(c, params);
      case "LIST":
        return this.onList(c, params);
      case "MONITOR":
        return this.onMonitor(c, params);
      case "SILENCE": {
        if (this.silenceLimit === null) return this.unknownCommand(c, command);
        const change = params[0] ?? "";
        if (change.startsWith("+")) this.silenced.add(change.slice(1));
        else if (change.startsWith("-")) this.silenced.delete(change.slice(1));
        return;
      }
      case "REGISTER":
      case "VERIFY":
        if (!c.caps.has("draft/account-registration")) return this.unknownCommand(c, command);
        return command === "REGISTER" ? this.onRegister(c, params) : this.onVerify(c, params);
      case "KNOCK":
        if (!this.knock) return this.unknownCommand(c, command);
        return this.onKnock(c, params[0] ?? "");
      case "OPER":
        return this.onOper(c, params);
      case "SETNAME":
        if (!c.caps.has("setname")) return this.unknownCommand(c, command);
        return this.onSetname(c, params[0] ?? "");
      default:
        return this.unknownCommand(c, command);
    }
  }

  /**
   * REGISTER <account|*> <email|*> <password>, as Ergo answers it (draft/account-registration).
   * "*" is your nick. With an email, the account waits for VERIFY with `verifyCode`;
   * without one, it is made and you are logged in to it. A password under 5 letters is
   * weak. Only one account per nick, unless the cap value has custom-account-name.
   */
  private onRegister(c: Client, params: string[]): void {
    const [named = "", email = "", password = ""] = params;
    const account = named === "*" ? c.nick! : named;
    const flags = (this.accountRegistration ?? "").split(",");
    const fail = (code: string, text: string) => this.send(c, `:${SERVER_NAME} FAIL REGISTER ${code} ${account} :${text}`);
    if (c.account) return fail("ALREADY_AUTHENTICATED", "You are already logged in");
    if (!flags.includes("custom-account-name") && this.lower(account) !== this.lower(c.nick!)) {
      return fail("ACCOUNT_NAME_MUST_BE_NICK", "Your account name must be your nick");
    }
    if (this.accounts.has(this.lower(account))) return fail("ACCOUNT_EXISTS", "Account already exists");
    if (flags.includes("email-required") && email === "*") return fail("INVALID_EMAIL", "An email address is required");
    if (password.length < 5) return fail("WEAK_PASSWORD", "Password is too weak");
    const withEmail = email !== "*";
    this.accounts.set(this.lower(account), { name: account, password, code: withEmail ? this.verifyCode : null });
    if (withEmail) {
      return this.send(
        c,
        `:${SERVER_NAME} REGISTER VERIFICATION_REQUIRED ${account} :Account created, pending verification; verification code has been sent to ${email}`,
      );
    }
    this.send(c, `:${SERVER_NAME} REGISTER SUCCESS ${account} :Account successfully registered`);
    this.logIn(c, account);
  }

  /** VERIFY <account|*> <code>: ends a REGISTER that waits for its code, and logs you in. */
  private onVerify(c: Client, params: string[]): void {
    const [named = "", code = ""] = params;
    const account = named === "*" ? c.nick! : named;
    const made = this.accounts.get(this.lower(account));
    if (c.account) {
      return this.send(c, `:${SERVER_NAME} FAIL VERIFY ALREADY_AUTHENTICATED ${account} :You are already logged in`);
    }
    if (!made || made.code !== code) {
      return this.send(c, `:${SERVER_NAME} FAIL VERIFY INVALID_CODE ${account} :Invalid or expired code`);
    }
    made.code = null;
    this.send(c, `:${SERVER_NAME} VERIFY SUCCESS ${made.name} :Account successfully registered`);
    this.logIn(c, made.name);
  }

  /** Logs the client in to `account`, with 900: after SASL, REGISTER or VERIFY. */
  private logIn(c: Client, account: string): void {
    c.account = account;
    this.reply(c, "900", `${hostmask(c.nick ?? account)} ${account} :You are now logged in as ${account}`);
  }

  /**
   * LIST, as Solanum answers it: 321, one 322 per channel with users, 323. Of the
   * arguments, only the ELIST U conditions count ("LIST >2", "LIST >1,<4"); masks and
   * other conditions are ignored, as ergo does.
   */
  private onList(c: Client, params: string[]): void {
    const failure = this.listFailure?.how;
    if (this.listFailure && --this.listFailure.left === 0) this.listFailure = null;
    if (failure === "refuse") {
      this.reply(c, "263", "LIST :This command could not be completed because it has been used recently, and is rate-limited.");
      return this.reply(c, "323", ":End of /LIST");
    }
    if (failure === "notice") {
      this.send(c, `:${SERVER_NAME} NOTICE ${c.nick} :You must wait 1m0s after connecting before you can use /LIST.`);
      return this.reply(c, "323", ":End of /LIST");
    }
    let min = 1;
    let max = Infinity;
    for (const cond of params.join(",").split(",")) {
      const m = /^([<>])(\d+)$/.exec(cond);
      if (m?.[1] === ">") min = Math.max(min, Number(m[2]) + 1);
      if (m?.[1] === "<") max = Math.min(max, Number(m[2]) - 1);
    }
    const rows = this.emptyList
      ? []
      : [...this.channels.values()].filter((ch) => ch.members.size >= min && ch.members.size <= max);
    this.reply(c, "321", "Channel :Users  Name");
    const shown = failure === "stall" ? rows.slice(0, Math.ceil(rows.length / 2)) : rows;
    const lines = shown.map((ch) => `${ch.name} ${ch.members.size} :${ch.topic}`);
    // A chunk every LIST_TICK_MS, until the client leaves. Unpaced, the first chunk is all.
    const perTick =
      this.listRate > 0 ? Math.max(1, Math.round((this.listRate * LIST_TICK_MS) / 1000)) : lines.length;
    let next = 0;
    const tick = () => {
      if (!this.clients.has(c)) return;
      for (const line of lines.slice(next, next + perTick)) this.reply(c, "322", line);
      next += perTick;
      if (next < lines.length) setTimeout(tick, LIST_TICK_MS);
      else if (failure !== "stall") this.reply(c, "323", ":End of /LIST");
    };
    tick();
  }

  /** Online: a client uses the nick, or a fake user by that name has not quit. */
  private isOnline(nick: string): boolean {
    return this.clientByNick(nick) !== undefined || this.present.has(this.lower(nick));
  }

  /** A fake user comes online or goes offline. Clients that MONITOR it hear of a change. */
  private setPresent(nick: string, online: boolean): void {
    const key = this.lower(nick);
    if (this.present.has(key) === online) return;
    if (online) this.present.add(key);
    else this.present.delete(key);
    this.tellMonitors(nick);
  }

  /** Sends 730 or 731 for `nick`, as it is now, to each client that MONITORs it. */
  private tellMonitors(nick: string): void {
    const key = this.lower(nick);
    for (const c of this.clients) {
      if (c.monitors.has(key)) this.sendMonitorStatus(c, [nick]);
    }
  }

  /** 730 (online) for the nicks that are online, 731 (offline) for the rest. */
  private sendMonitorStatus(c: Client, nicks: readonly string[]): void {
    const online: string[] = [];
    const offline: string[] = [];
    for (const n of nicks) (this.isOnline(n) ? online : offline).push(n);
    if (online.length > 0) this.reply(c, "730", `:${online.map(hostmask).join(",")}`);
    if (offline.length > 0) this.reply(c, "731", `:${offline.join(",")}`);
  }

  /**
   * IRCv3 MONITOR: "+ a,b" adds and answers with each one's status, "- a" removes, "C"
   * clears, "L" lists, "S" sends every status. Past `monitorLimit`, 734 names the nicks
   * not added.
   */
  private onMonitor(c: Client, params: string[]): void {
    if (this.monitorLimit === null) return this.unknownCommand(c, "MONITOR");
    const targets = (params[1] ?? "").split(",").filter(Boolean);
    switch (params[0]) {
      case "+": {
        const added: string[] = [];
        for (const [i, nick] of targets.entries()) {
          const key = this.lower(nick);
          if (!c.monitors.has(key) && c.monitors.size >= this.monitorLimit) {
            this.reply(c, "734", `${this.monitorLimit} ${targets.slice(i).join(",")} :Monitor list is full.`);
            break;
          }
          c.monitors.set(key, nick);
          added.push(nick);
        }
        return this.sendMonitorStatus(c, added);
      }
      case "-":
        for (const nick of targets) c.monitors.delete(this.lower(nick));
        return;
      case "C":
        c.monitors.clear();
        return;
      case "L":
        if (c.monitors.size > 0) this.reply(c, "732", `:${[...c.monitors.values()].join(",")}`);
        return this.reply(c, "733", ":End of MONITOR list");
      case "S":
        return this.sendMonitorStatus(c, [...c.monitors.values()]);
    }
  }

  private unknownCommand(c: Client, command: string): void {
    this.reply(c, "421", `${command} :Unknown command`);
  }

  /** The capabilities CAP LS offers, with their values, such as "sasl=PLAIN". */
  caps(): string[] {
    const { maxBytes, maxLines } = this.multiline;
    const multiline = `draft/multiline=max-bytes=${maxBytes}${maxLines === undefined ? "" : `,max-lines=${maxLines}`}`;
    const own = CAPS.filter(
      (x) =>
        (this.labeledResponse || x !== "labeled-response") &&
        (this.readMarkerCap || x !== "draft/read-marker"),
    ).map((x) => (x === "draft/multiline" ? multiline : x));
    const registration =
      this.accountRegistration === null
        ? []
        : [`draft/account-registration${this.accountRegistration ? `=${this.accountRegistration}` : ""}`];
    // extraCaps comes after the filter: a test may withhold a cap and offer it with another value.
    return [...[...own, ...registration].filter((x) => !this.withheldCaps.has(capName(x))), ...this.extraCaps];
  }

  private onCap(c: Client, params: string[]): void {
    if (this.rejectCap) return this.unknownCommand(c, "CAP");
    const sub = (params[0] ?? "").toUpperCase();
    const me = c.registered ? c.nick! : "*";
    if (sub === "LS") {
      c.capNegotiating = true;
      this.send(c, `:${SERVER_NAME} CAP ${me} LS :${this.caps().join(" ")}`);
    } else if (sub === "LIST") {
      this.send(c, `:${SERVER_NAME} CAP ${me} LIST :${[...c.caps].join(" ")}`);
    } else if (sub === "REQ") {
      c.capNegotiating = true;
      const wanted = (params[1] ?? "").split(" ").filter(Boolean);
      const names = this.caps().map(capName);
      const ok = wanted.every((w) => names.includes(w.replace(/^-/, "")) && !this.refusedCaps.has(w));
      if (!ok) {
        this.send(c, `:${SERVER_NAME} CAP ${me} NAK :${wanted.join(" ")}`);
        return;
      }
      for (const w of wanted) {
        if (w.startsWith("-")) c.caps.delete(w.slice(1));
        else c.caps.add(w);
      }
      this.send(c, `:${SERVER_NAME} CAP ${me} ACK :${wanted.join(" ")}`);
    } else if (sub === "END") {
      c.capNegotiating = false;
      this.tryRegister(c);
    }
  }

  /**
   * SASL PLAIN: any account and password is accepted. SASL EXTERNAL: any TLS client
   * certificate is accepted, and its CN is the account; without one it fails with 904.
   */
  private onAuthenticate(c: Client, arg: string): void {
    const mech = arg.toUpperCase();
    if (mech === "PLAIN" || mech === "EXTERNAL") {
      c.saslPending = mech;
      this.send(c, "AUTHENTICATE +");
      return;
    }
    const pending = c.saslPending;
    c.saslPending = null;
    if (!pending || this.rejectSasl) {
      this.reply(c, "904", ":SASL authentication failed");
      return;
    }
    let account: string;
    if (pending === "EXTERNAL") {
      const cn = c.sock instanceof TLSSocket ? c.sock.getPeerCertificate()?.subject?.CN : undefined;
      if (!cn) {
        this.reply(c, "904", ":SASL authentication failed");
        return;
      }
      account = String(cn);
    } else {
      const parts = Buffer.from(arg, "base64").toString("utf-8").split("\0");
      account = parts[1] || parts[0] || "user";
      const made = this.accounts.get(this.lower(account));
      if (made && (made.password !== parts[2] || made.code !== null)) {
        this.reply(c, "904", ":SASL authentication failed");
        return;
      }
    }
    this.logIn(c, account);
    this.reply(c, "903", ":SASL authentication successful");
  }

  private onNick(c: Client, nick: string): void {
    if (!nick) return this.reply(c, "431", ":No nickname given");
    if (this.nickTaken(nick, c)) return this.reply(c, "433", `${nick} :Nickname is already in use`);
    const refused = this.refusedNicks.get(this.lower(nick)) ?? (c.registered ? undefined : this.refusedAtLogin.get(this.lower(nick)));
    if (refused) return this.reply(c, refused, `${nick} :${NICK_REFUSALS[refused] ?? "Nickname is already in use"}`);
    if (this.held.has(this.lower(nick))) {
      return this.reply(c, "437", `${nick} :${NICK_REFUSALS["437"]}`);
    }
    if (!c.registered || !c.nick) {
      c.nick = nick;
      return this.tryRegister(c);
    }
    const old = c.nick;
    const line = `:${hostmask(old)} NICK :${nick}`;
    c.nick = nick;
    this.tellMonitors(old);
    this.tellMonitors(nick);
    const told = new Set<Client>([c]);
    for (const ch of this.channels.values()) {
      const m = ch.members.get(this.lower(old));
      if (!m || m.client !== c) continue;
      ch.members.delete(this.lower(old));
      ch.members.set(this.lower(nick), { ...m, nick });
      for (const other of ch.members.values()) if (other.client) told.add(other.client);
    }
    for (const t of told) this.send(t, line);
  }

  /**
   * Registers the client as soon as NICK and USER are in and CAP negotiation is over, like
   * soju and Ergo. A CAP LS that comes after NICK and USER is too late to hold it.
   */
  private tryRegister(c: Client): void {
    if (c.registered || !c.nick || !c.user || c.capNegotiating) return;
    c.registered = true;
    if (c.preAway) this.setAway(c.nick, c.preAway);
    this.tellMonitors(c.nick);
    this.reply(c, "001", `:Welcome to ${this.network}, ${c.nick}`);
    this.reply(c, "002", `:Your host is ${SERVER_NAME}, running fakeircd`);
    this.reply(c, "003", ":This server was created just now");
    this.reply(c, "004", `${SERVER_NAME} fakeircd io bklnt`);
    if (this.sendIsupport) this.reply(
      c,
      "005",
      [
        `NETWORK=${this.network}`,
        ...(this.casemapping ? [`CASEMAPPING=${this.casemapping}`] : []),
        ...(this.safeRate ? ["SAFERATE"] : []),
        ...(this.bouncerNetId ? [`BOUNCER_NETID=${this.bouncerNetId}`] : []),
        ...(this.chanmodes ? [`CHANMODES=${this.chanmodes}`] : []),
        ...(this.monitorLimit === null ? [] : [this.monitorLimit === Infinity ? "MONITOR" : `MONITOR=${this.monitorLimit}`]),
        ...(this.silenceLimit === null ? [] : [`SILENCE=${this.silenceLimit}`]),
        ...(this.knock ? ["KNOCK"] : []),
        ...(this.whox ? ["WHOX"] : []),
        ...(this.botMode ? ["BOT=B"] : []),
        ...(this.clientTagDeny === null ? [] : [`CLIENTTAGDENY=${this.clientTagDeny}`]),
        ...(this.chanlimit === null ? [] : [`CHANLIMIT=${this.chanlimit}`]),
        `CHANTYPES=# PREFIX=(ov)${PREFIXES} CHATHISTORY=${this.chathistoryLimit} ELIST=U SAFELIST :are supported by this server`,
      ].join(" "),
    );
    if (this.loginRealname !== null) this.send(c, `:${hostmask(c.nick!)} SETNAME :${this.loginRealname}`);
    this.sendMotd(c);
    for (const name of this.replayChannels) this.joinClient(c, name);
  }

  private sendMotd(c: Client): void {
    if (this.motd === null) return this.reply(c, "422", ":MOTD File is missing");
    this.reply(c, "375", `:- ${SERVER_NAME} Message of the day -`);
    for (const line of this.motd) this.reply(c, "372", `:- ${line}`);
    this.reply(c, "376", ":End of /MOTD command.");
  }

  /**
   * KNOCK #chan, as Solanum answers it: 714 if you are in it, 711 to you, and 710 to
   * each op of it that is a client. Every channel here counts as closed.
   */
  private onKnock(c: Client, name: string): void {
    const ch = this.channels.get(this.lower(name));
    if (!ch) return this.reply(c, "401", `${name} :No such nick/channel`);
    if (ch.members.get(this.lower(c.nick!))?.client === c) return this.reply(c, "714", `${ch.name} :You're already on that channel`);
    for (const m of ch.members.values()) {
      if (m.client && m.prefix === "@") this.send(m.client, `:${SERVER_NAME} 710 ${m.nick} ${ch.name} ${hostmask(c.nick!)} :has asked for an invite.`);
    }
    this.reply(c, "711", `${ch.name} :Your KNOCK has been delivered.`);
  }

  /** OPER name password: 381 for a block in `opers`, 464 for a wrong password, 491 for no block. */
  private onOper(c: Client, params: string[]): void {
    const [name = "", password = ""] = params;
    if (!name || !password) return this.reply(c, "461", "OPER :Not enough parameters");
    const want = this.opers.get(name);
    if (want === undefined) return this.reply(c, "491", ":No appropriate operator blocks were found for your host");
    if (want !== password) return this.reply(c, "464", ":Password incorrect");
    this.reply(c, "381", ":You are now an IRC operator");
  }

  /** SETNAME :realname, as Ergo answers it: FAIL for an empty or long one, else the echo to you. */
  private onSetname(c: Client, realname: string): void {
    if (!realname || realname.length > 50) {
      return this.send(c, `:${SERVER_NAME} FAIL SETNAME INVALID_REALNAME :Realname is not valid`);
    }
    this.send(c, `:${hostmask(c.nick!)} SETNAME :${realname}`);
  }

  private onJoin(c: Client, params: string[]): void {
    // "JOIN 0" leaves every channel, with a PART for each.
    if (params[0] === "0") {
      return this.onPart(c, [this.channelsOf(c.nick!).join(",")]);
    }
    const names = (params[0] ?? "").split(",").filter(Boolean);
    const keys = (params[1] ?? "").split(",");
    names.forEach((name, i) => {
      const key = this.lower(name);
      if (!isChannel(name)) return this.reply(c, "403", `${name} :No such channel`);
      if (this.silent.has(key)) return;
      if (this.banned.has(key)) return this.reply(c, "474", `${name} :Cannot join channel (+b)`);
      const to = this.forwards.get(key);
      if (to) {
        this.reply(c, "470", `${name} ${to} :Forwarding to another channel`);
        return this.joinClient(c, to);
      }
      const ch = this.channels.get(key);
      if (ch?.key && ch.key !== keys[i])
        return this.reply(c, "475", `${name} :Cannot join channel (+k)`);
      this.joinClient(c, name);
    });
  }

  /**
   * The channel `name` and the client's place in it, or the numeric that refuses a
   * channel command: 403 for no channel, 442 when not in it, 482 when `needOp` and not an op.
   */
  private opChannel(c: Client, name: string, needOp: boolean): Channel | undefined {
    const ch = this.channels.get(this.lower(name));
    if (!ch) return void this.reply(c, "403", `${name} :No such channel`);
    const me = ch.members.get(this.lower(c.nick!));
    if (me?.client !== c) return void this.reply(c, "442", `${ch.name} :You're not on that channel`);
    if (needOp && me.prefix !== "@") return void this.reply(c, "482", `${ch.name} :You're not channel operator`);
    return ch;
  }

  /**
   * MODE. "#chan" alone answers 324, and "#chan +b" (a list letter, no mask) the list. A
   * change needs ops (482), and goes to every member as sent. +o and +v change the
   * prefix, and +b, +e, +I and +q their list; other modes change nothing here.
   */
  private onMode(c: Client, params: string[]): void {
    const [target = "", change = "", ...args] = params;
    if (!isChannel(target)) return this.onUserMode(c, target, change);
    if (!change) return this.reply(c, "324", `${target} +nt`);
    const chanmodes = this.chanmodes ?? DEFAULT_CHANMODES;
    const listed = /^\+?(\S)$/.exec(change)?.[1];
    if (args.length === 0 && listed && LIST_REPLIES[listed] && chanmodes.split(",")[0]!.includes(listed)) {
      return this.sendList(c, target, listed);
    }
    const ch = this.opChannel(c, target, true);
    if (!ch) return;
    for (const { add, mode, arg } of parseModes([change, ...args], chanmodes, "ov")) {
      if (LIST_REPLIES[mode] && arg) {
        const list = (ch.lists.get(mode) ?? []).filter((e) => e.mask !== arg);
        if (add) list.push({ mask: arg, setBy: hostmask(c.nick!), setAt: Math.floor(this.now() / 1000) });
        ch.lists.set(mode, list);
        continue;
      }
      const m = (mode === "o" || mode === "v") && ch.members.get(this.lower(arg ?? ""));
      if (!m) continue;
      const symbol = mode === "o" ? "@" : "+";
      if (add && m.prefix !== "@") m.prefix = symbol;
      else if (!add && m.prefix === symbol) m.prefix = "";
    }
    this.channelEvent(ch, c.nick!, `MODE ${ch.name} ${[change, ...args].join(" ")}`);
  }

  /** One list of a channel, such as its bans: an entry numeric for each mask, then the end. */
  private sendList(c: Client, name: string, letter: string): void {
    const { entry, end, endText, needOp } = LIST_REPLIES[letter]!;
    const ch = this.opChannel(c, name, needOp);
    if (!ch) return;
    const repeat = letter === "q" ? "q " : "";
    for (const e of ch.lists.get(letter) ?? []) this.reply(c, entry, `${ch.name} ${repeat}${e.mask} ${e.setBy} ${e.setAt}`);
    this.reply(c, end, `${ch.name} ${repeat}:${endText}`);
  }

  /**
   * MODE on a nick: only your own (502 for another). With no change, 221 says your
   * modes; a change that changed something comes back as a MODE line, as sent.
   */
  private onUserMode(c: Client, target: string, change: string): void {
    if (this.lower(target) !== this.lower(c.nick ?? "")) {
      return this.reply(c, "502", ":Can't change mode for other users");
    }
    if (!change) return this.reply(c, "221", `+${c.userModes}`);
    const before = c.userModes;
    c.userModes = applyUserModes(before, change);
    if (c.userModes !== before) this.send(c, `:${hostmask(c.nick!)} MODE ${c.nick} :${change}`);
  }

  /** KICK #chan nick [:reason]: needs ops (482), and the nick in the channel (441). */
  private onKick(c: Client, params: string[]): void {
    const [channel = "", nick = "", reason = ""] = params;
    const ch = this.opChannel(c, channel, true);
    if (!ch) return;
    if (!ch.members.has(this.lower(nick))) return this.reply(c, "441", `${nick} ${ch.name} :They aren't on that channel`);
    this.kick(c.nick!, ch.name, nick, reason);
  }

  /** INVITE nick #chan: 341 to the sender, and the INVITE to the nick if a client has it. */
  private onInviteCommand(c: Client, params: string[]): void {
    const [nick = "", channel = ""] = params;
    const ch = this.opChannel(c, channel, false);
    if (!ch) return;
    if (ch.members.has(this.lower(nick))) return this.reply(c, "443", `${nick} ${ch.name} :is already on channel`);
    const to = this.clientByNick(nick);
    if (!to && !this.isOnline(nick)) return this.reply(c, "401", `${nick} :No such nick/channel`);
    this.reply(c, "341", `${nick} ${ch.name}`);
    if (to) this.send(to, `:${hostmask(c.nick!)} INVITE ${to.nick} ${ch.name}`);
  }

  private joinClient(c: Client, name: string): void {
    const ch = this.ensureChannel(name);
    const nick = c.nick!;
    if (ch.members.get(this.lower(nick))?.client === c) return;
    this.addMember(ch, nick, "", c);
    this.channelEvent(ch, nick, `JOIN ${ch.name}`);
    // draft/read-marker: the marker goes after the JOIN and before the end of NAMES.
    this.sendMarkRead(c, ch.name);
    if (ch.topic) this.sendTopic(c, ch);
    this.sendNames(c, ch);
  }

  /**
   * MARKREAD <target> [timestamp=...]: without a time, asks for the marker. With one,
   * moves it forward (never back) and tells every client. Like soju, a time in the
   * future becomes now.
   */
  private onMarkRead(c: Client, params: string[]): void {
    if (this.ignoreMarkRead) return;
    const [target, value] = params;
    if (!target) return this.send(c, `:${SERVER_NAME} FAIL MARKREAD NEED_MORE_PARAMS :Missing target`);
    if (this.failMarkRead) {
      return this.send(c, `:${SERVER_NAME} FAIL MARKREAD INTERNAL_ERROR ${target} :Internal error`);
    }
    if (value === undefined) return this.sendMarkRead(c, target);
    const ms = parseTimestampParam(value);
    if (ms === undefined) {
      return this.send(c, `:${SERVER_NAME} FAIL MARKREAD INVALID_PARAMS ${target} :Bad timestamp`);
    }
    const known = this.readMarkers.get(this.lower(target));
    if (known !== undefined && known >= ms) return this.sendMarkRead(c, target);
    this.setReadMarker(target, Math.min(ms, this.now()));
  }

  /** Tells a client with draft/read-marker the marker for a target ("*" if none). */
  private sendMarkRead(c: Client, target: string): void {
    if (!c.registered || !c.nick || !c.caps.has("draft/read-marker")) return;
    const ms = this.readMarkers.get(this.lower(target));
    const value = ms === undefined ? "*" : timestampParam(ms);
    this.send(c, `:${hostmask(c.nick)} MARKREAD ${target} ${value}`);
  }

  /** 332 and 333: the topic and who set it. */
  private sendTopic(c: Client, ch: Channel): void {
    this.reply(c, "332", `${ch.name} :${ch.topic}`);
    if (this.omitTopicWho) return;
    this.reply(c, "333", `${ch.name} ${ch.topicBy} ${Math.floor(this.now() / 1000)}`);
  }

  /**
   * As real servers do, in as many 353 lines as it takes: about 400 bytes of names each,
   * so a line with its prefix stays under 512 bytes.
   */
  private sendNames(c: Client, ch: Channel): void {
    let line: string[] = [];
    let bytes = 0;
    for (const name of this.names(ch)) {
      const size = Buffer.byteLength(name) + 1;
      if (line.length > 0 && bytes + size > 400) {
        this.reply(c, "353", `= ${ch.name} :${line.join(" ")}`);
        line = [];
        bytes = 0;
      }
      line.push(name);
      bytes += size;
    }
    this.reply(c, "353", `= ${ch.name} :${line.join(" ")}`);
    this.reply(c, "366", `${ch.name} :End of /NAMES list.`);
  }

  private onPart(c: Client, params: string[]): void {
    for (const name of (params[0] ?? "").split(",").filter(Boolean)) {
      if (this.partIgnored.has(this.lower(name))) continue;
      const ch = this.channels.get(this.lower(name));
      if (!ch || ch.members.get(this.lower(c.nick!))?.client !== c) {
        this.reply(c, "442", `${name} :You're not on that channel`);
        continue;
      }
      this.toMembers(
        ch,
        `:${hostmask(c.nick!)} PART ${ch.name}${params[1] ? ` :${params[1]}` : ""}`,
      );
      ch.members.delete(this.lower(c.nick!));
    }
  }

  private onMessage(c: Client, command: "PRIVMSG" | "NOTICE", params: string[], parts?: MultilinePart[]): void {
    const [targets = "", text = ""] = params;
    for (const target of targets.split(",").filter(Boolean)) {
      if (isChannel(target)) {
        const ch = this.channels.get(this.lower(target));
        if (!ch) {
          if (command === "PRIVMSG") this.reply(c, "403", `${target} :No such channel`);
          continue;
        }
        if (!this.mayPost(c, ch)) {
          if (command === "PRIVMSG") this.reply(c, "404", `${target} :Cannot send to channel`);
          continue;
        }
        this.deliver(c.nick!, command, ch.name, text, c, parts);
      } else if (this.clientByNick(target) || this.isFakeUser(target)) {
        this.deliver(c.nick!, command, target, text, c, parts);
        const away = this.away.get(this.lower(target));
        if (away && command === "PRIVMSG") this.reply(c, "301", `${target} :${away}`);
        if (command === "PRIVMSG" && !this.clientByNick(target)) this.answerCtcp(c, target, text);
      } else if (command === "PRIVMSG") {
        this.reply(c, "401", `${target} :No such nick/channel`);
      }
    }
  }

  /** True when `c` is in `ch` and the channel is not +m (see moderate). */
  private mayPost(c: Client, ch: { name: string; members: Map<string, Member> }): boolean {
    return ch.members.get(this.lower(c.nick!))?.client === c && !this.moderated.has(this.lower(ch.name));
  }

  /**
   * A TAGMSG, as Ergo answers it: 401 for a nick that is not here, 403 or 404 for a
   * channel it can't go to, else an ACK. Each answer carries the TAGMSG's label. The
   * tags go to nobody.
   */
  private onTagmsg(c: Client, target: string, label: string | undefined): void {
    const tags: Record<string, string> = label === undefined ? {} : { label };
    const error = (numeric: string, text: string) => this.send(c, `:${SERVER_NAME} ${numeric} ${c.nick} ${target} :${text}`, tags);
    if (isChannel(target)) {
      const ch = this.channels.get(this.lower(target));
      if (!ch) return error("403", "No such channel");
      if (!this.mayPost(c, ch)) return error("404", "Cannot send to channel");
    } else if (!this.clientByNick(target) && !this.isFakeUser(target)) {
      return error("401", "No such nick/channel");
    }
    if (label !== undefined && c.caps.has("labeled-response")) this.send(c, `:${SERVER_NAME} ACK`, tags);
  }

  /**
   * A fake user answers a CTCP VERSION, PING or TIME query from a client, as a real
   * client would, after `ctcpDelayMs`:
   *
   *   PRIVMSG alice :\x01PING 123\x01 -> :alice!... NOTICE goose :\x01PING 123\x01
   */
  private answerCtcp(c: Client, from: string, text: string): void {
    const ctcp = parseCtcp(text);
    if (!ctcp) return;
    const answer =
      ctcp.command === "VERSION" ? "fakeircd 1.0"
      : ctcp.command === "PING" ? ctcp.text
      : ctcp.command === "TIME" ? new Date(this.now()).toISOString()
      : undefined;
    if (answer === undefined) return;
    const body = `\x01${ctcp.command}${answer ? ` ${answer}` : ""}\x01`;
    setTimeout(() => {
      if (this.clients.has(c)) this.deliver(from, "NOTICE", c.nick!, body, null);
    }, this.ctcpDelayMs);
  }

  private isFakeUser(nick: string): boolean {
    for (const ch of this.channels.values()) {
      const m = ch.members.get(this.lower(nick));
      if (m && !m.client) return true;
    }
    return false;
  }

  private onTopic(c: Client, params: string[]): void {
    const ch = this.channels.get(this.lower(params[0] ?? ""));
    if (!ch) return this.reply(c, "403", `${params[0] ?? "*"} :No such channel`);
    if (params.length < 2) {
      if (!ch.topic) return this.reply(c, "331", `${ch.name} :No topic is set`);
      return this.sendTopic(c, ch);
    }
    ch.topic = params[1]!;
    ch.topicBy = c.nick!;
    this.toMembers(ch, `:${hostmask(c.nick!)} TOPIC ${ch.name} :${ch.topic}`);
  }

  private onWhois(c: Client, nick: string): void {
    const client = this.clientByNick(nick);
    if (!client && !this.isFakeUser(nick)) {
      this.reply(c, "401", `${nick} :No such nick/channel`);
      return this.reply(c, "318", `${nick} :End of /WHOIS list.`);
    }
    const shown = client?.nick ?? nick;
    const chans = [...this.channels.values()]
      .filter((ch) => ch.members.has(this.lower(nick)))
      .map((ch) => ch.members.get(this.lower(nick))!.prefix + ch.name);
    this.reply(c, "311", `${shown} ${this.userhost(shown)} * :${this.realname(shown)}`);
    if (chans.length) this.reply(c, "319", `${shown} :${chans.join(" ")}`);
    this.reply(c, "312", `${shown} ${SERVER_NAME} :${this.network}`);
    const away = this.away.get(this.lower(nick));
    if (away) this.reply(c, "301", `${shown} :${away}`);
    if (client?.account) this.reply(c, "330", `${shown} ${client.account} :is logged in as`);
    for (const line of this.whoisLines.get(this.lower(nick)) ?? []) {
      const [code = "", ...rest] = line.split(" ");
      this.reply(c, code, [shown, ...rest].join(" "));
    }
    this.reply(c, "318", `${shown} :End of /WHOIS list.`);
  }

  /**
   * WHO `mask`: a 352 per member of a channel, or for the one nick the mask names. A
   * mask with wildcards matches nobody here.
   *
   *   352 goose #honk ~alice fake.host fake.irc alice H@ :0 alice the fake user
   *
   * With `whox` and a second param "%fields,token", a 354 with the fields of "%tcuhnfar",
   * whatever the fields asked, and 0 for the account:
   *
   *   354 goose 189 #honk ~alice fake.host alice H@ 0 :alice the fake user
   */
  private onWho(c: Client, mask: string, fields?: string): void {
    const ch = this.channels.get(this.lower(mask));
    const token = this.whox && fields?.startsWith("%") ? (fields.split(",")[1] ?? "") : undefined;
    const row = (channel: string, nick: string, prefix: string) => {
      const shown = this.clientByNick(nick)?.nick ?? nick;
      const here = this.away.has(this.lower(nick)) ? "G" : "H";
      const flags = `${here}${prefix}${this.botMode && this.bots.has(this.lower(nick)) ? "B" : ""}`;
      if (token !== undefined) {
        const [user, host] = this.userhost(shown).split(" ");
        return this.reply(c, "354", `${token} ${channel} ${user} ${host} ${shown} ${flags} 0 :${this.realname(shown)}`);
      }
      this.reply(c, "352", `${channel} ${this.userhost(shown)} ${SERVER_NAME} ${shown} ${flags} :0 ${this.realname(shown)}`);
    };
    if (ch) for (const m of ch.members.values()) row(ch.name, m.nick, m.prefix);
    else if (this.clientByNick(mask) || this.isFakeUser(mask)) row("*", mask, "");
    this.reply(c, "315", `${mask} :End of /WHO list.`);
  }

  /** "~alice fake.host": the user and host that WHOIS, WHO and WHOWAS give for `nick`. */
  private userhost(nick: string): string {
    return `~${this.lower(nick)} fake.host`;
  }

  /** "alice the fake user", or "goose the client". */
  private realname(nick: string): string {
    return `${nick} the ${this.clientByNick(nick) ? "client" : "fake user"}`;
  }

  /** WHOWAS `nick`: a 314 and a 312 for each time a fake user of that nick quit, else 406. */
  private onWhowas(c: Client, nick: string): void {
    const gone = this.gone.get(this.lower(nick)) ?? [];
    if (gone.length === 0) this.reply(c, "406", `${nick} :There was no such nickname`);
    for (const g of gone) {
      this.reply(c, "314", `${g.nick} ${this.userhost(g.nick)} * :${this.realname(g.nick)}`);
      this.reply(c, "312", `${g.nick} ${SERVER_NAME} :${new Date(g.at).toUTCString()}`);
    }
    this.reply(c, "369", `${nick} :End of WHOWAS`);
  }

  /** Answers the CHATHISTORY requests that holdHistoryIn held, and stops holding. */
  releaseHistory(): void {
    this.holdHistoryIn.clear();
    for (const answer of this.heldHistory.splice(0)) answer();
  }

  /**
   * CHATHISTORY LATEST, BEFORE, AFTER and TARGETS, from the stored messages. With
   * labeled-response, the `label` goes on the FAIL or on the opening BATCH line.
   */
  private onChathistory(c: Client, params: string[], label?: string): void {
    const sub = (params[0] ?? "").toUpperCase();
    const labelTag = { label: label ?? "" };
    if (this.holdHistoryIn.has(this.lower(params[1] ?? ""))) {
      this.heldHistory.push(() => this.onChathistory(c, params, label));
      return;
    }
    if (this.ignoreHistory.has(sub)) return;
    if (
      this.failHistory ||
      this.failHistoryIn.has(this.lower(params[1] ?? "")) ||
      (this.failTargets && sub === "TARGETS")
    ) {
      this.send(
        c,
        `:${SERVER_NAME} FAIL CHATHISTORY MESSAGE_ERROR ${sub || "*"} ${params[1] ?? "*"} :Messages could not be retrieved`,
        labelTag,
      );
      return;
    }
    const me = this.lower(c.nick!);
    const limit = Math.min(this.chathistoryLimit, Number(sub === "BETWEEN" ? params[4] : params[3]) || 50);
    if (sub === "TARGETS") {
      const from = this.anchorTime(params[1]) ?? 0;
      const to = this.anchorTime(params[2]) ?? this.now();
      // Each channel and DM partner with a message in the range, like soju, by the time of
      // its latest message, oldest first, up to `limit`.
      const latest = new Map<string, { name: string; time: number }>();
      for (const m of this.history) {
        if (m.time < Math.min(from, to) || m.time > Math.max(from, to)) continue;
        const other = isChannel(m.target)
          ? m.target
          : this.lower(m.from) === me ? m.target : this.lower(m.target) === me ? m.from : null;
        if (!other || this.hiddenTargets.has(this.lower(other))) continue;
        const key = this.lower(other);
        latest.set(key, { name: latest.get(key)?.name ?? other, time: Math.max(latest.get(key)?.time ?? 0, m.time) });
      }
      const named = [...latest.values()].sort((x, y) => x.time - y.time).slice(0, limit);
      const ref = `t${this.nextBatch++}`;
      this.send(c, `:${SERVER_NAME} BATCH +${ref} draft/chathistory-targets`, labelTag);
      for (const { name: nick, time } of named) {
        this.send(c, `CHATHISTORY TARGETS ${nick} ${timestampParam(time)}`, {
          batch: ref,
        });
      }
      this.send(c, `:${SERVER_NAME} BATCH -${ref}`);
      return;
    }

    const target = params[1] ?? "";
    const inTarget = (m: StoredMessage) =>
      isChannel(target)
        ? this.lower(m.target) === this.lower(target)
        : (this.lower(m.from) === me && this.lower(m.target) === this.lower(target)) ||
          (this.lower(m.from) === this.lower(target) && this.lower(m.target) === me);
    let lines = this.history.filter(inTarget);
    const anchor = this.anchorTime(params[2], lines);
    if (sub === "LATEST") {
      if (anchor !== undefined) lines = lines.filter((m) => m.time > anchor);
      lines = lines.slice(-limit);
    } else if (sub === "BEFORE") {
      lines = lines.filter((m) => anchor === undefined || m.time < anchor).slice(-limit);
    } else if (sub === "AFTER") {
      lines = lines.filter((m) => anchor === undefined || m.time > anchor).slice(0, limit);
    } else {
      return this.send(
        c,
        `:${SERVER_NAME} FAIL CHATHISTORY INVALID_PARAMS ${sub} :Unsupported subcommand`,
        labelTag,
      );
    }

    const ref = `h${this.nextBatch++}`;
    this.send(c, `:${SERVER_NAME} BATCH +${ref} chathistory ${target}`, labelTag);
    for (const m of lines) {
      const tags = { batch: ref, time: new Date(m.time).toISOString(), msgid: m.msgid };
      if (m.command !== "EVENT") {
        this.sendMessage(c, m, ref);
      } else if (c.caps.has("draft/event-playback")) {
        this.send(c, `:${hostmask(m.from)} ${m.text}`, tags);
      } else {
        // Like Ergo: without event-playback, an Event plays back as a message from
        // HistServ, with "_" before its msgid. Ergo's text differs per kind ("dave
        // joined the channel"); this one only names the command.
        this.send(
          c,
          `:HistServ!HistServ@${SERVER_NAME} PRIVMSG ${m.target} :${m.from} ${m.text.split(" ")[0]!.toLowerCase()}`,
          { ...tags, msgid: `_${m.msgid}` },
        );
      }
    }
    this.send(c, `:${SERVER_NAME} BATCH -${ref}`);
  }

  /** "timestamp=..." or "msgid=..." to milliseconds. "*" and anything unknown give undefined. */
  private anchorTime(
    anchor: string | undefined,
    lines: StoredMessage[] = this.history,
  ): number | undefined {
    if (!anchor || anchor === "*") return undefined;
    if (anchor.startsWith("timestamp=")) return parseTimestampParam(anchor);
    if (anchor.startsWith("msgid=")) {
      return lines.find((m) => m.msgid === anchor.slice("msgid=".length))?.time;
    }
    return undefined;
  }
}

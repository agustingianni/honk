/**
 * PROTOTYPE, throwaway (branch prototype/e2e-dm). Plan A for encrypted DMs between two
 * honk users. It runs in the manager, which ADR 0008 turns into the Core, so every
 * Client of one honk shares a secure chat.
 *
 * Handshake: commit, then reveal (Pasini and Vaudenay), with new X25519 keys per chat.
 *
 *   alice -> bob    +honk-e2e 1 commit <sid> <SHA-256(label | A)>
 *   bob   -> alice  +honk-e2e 1 key    <sid> <B>
 *   alice -> bob    +honk-e2e 1 open   <sid> <A>        bob checks A against the commit
 *   both screens:   "Compare this code with bob: 482 913", then each types /secure ok
 *   either way      +honk-e2e 1 m      <sid> <counter(8) | AES-GCM(kind | text)>
 *   either way      +honk-e2e 1 end    <sid>
 *   either way      +honk-e2e 1 nochat <sid> <counter(8)>   "I cannot read your line from
 *                   chat <sid>, from this counter on" (after a restart). The other side starts
 *                   a new chat and sends those lines again. Counter all ones: "I am starting
 *                   a new chat myself".
 *
 * Keys: s = X25519, t = SHA-256(label | sid | A | B), each key = HKDF-SHA256(s, fixed salt,
 * info = label | t). The salt is fixed because RFC 5869 wants a salt the attacker does not
 * choose, and a man in the middle picks part of t. Every label says "honk-e2e v1".
 * One key per direction, so a counter is a safe AES-GCM nonce. Keys stay in memory only.
 */

import { githubListsKey, githubUserById, memoryTrust, type TrustStore, unpackVouch, verifySshsig, vouchMessage } from "./githubVerify.prototype.ts";
import { checkConfirm, deriveStage2, HKDF_SALT, type HonkKey, makeConfirm, memoryHonkKey, type Stage2 } from "./honkKey.prototype.ts";

type Bytes = Uint8Array<ArrayBuffer>;

const PREFIX = "+honk-e2e 1 ";
const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });

// ---------------------------------------------------------------- wire

export type Wire =
  | { op: "commit"; sid: string; data: Bytes }
  | { op: "key"; sid: string; data: Bytes }
  | { op: "open"; sid: string; data: Bytes }
  | { op: "m"; sid: string; data: Bytes }
  | { op: "end"; sid: string }
  | { op: "nochat"; sid: string; data: Bytes };

const SID_LEN = 12; // 9 random bytes in base64url
const WIRE_RE = /^\+honk-e2e 1 (commit|key|open|m|end|nochat) ([A-Za-z0-9_-]{12})(?: ([A-Za-z0-9_-]{1,700}))?$/;

export function isSecureLine(text: string): boolean {
  return text.startsWith(PREFIX);
}

export function b64(bytes: Bytes): string {
  return Buffer.from(bytes).toString("base64url");
}

/** Strict base64url: only the canonical spelling of exactly `len` bytes (any length when undefined). */
function unb64(s: string, len?: number): Bytes | undefined {
  const bytes = new Uint8Array(Buffer.from(s, "base64url"));
  if (b64(bytes) !== s) return undefined;
  if (len !== undefined && bytes.length !== len) return undefined;
  return bytes;
}

/** Undefined for anything that is not exactly one well-formed line. */
export function parseWire(text: string): Wire | undefined {
  const m = WIRE_RE.exec(text);
  if (!m) return undefined;
  const op = m[1] as Wire["op"];
  const sid = m[2]!;
  const rest = m[3];
  if (op === "end") return rest === undefined ? { op, sid } : undefined;
  if (rest === undefined) return undefined;
  const data = unb64(rest, op === "m" ? undefined : op === "nochat" ? 8 : 32);
  // A message is a counter (8), a kind byte, and the GCM tag (16) at least.
  if (!data || (op === "m" && data.length < 8 + 16 + 1)) return undefined;
  return { op, sid, data } as Wire;
}

export function formatWire(w: Wire): string {
  return w.op === "end" ? `${PREFIX}end ${w.sid}` : `${PREFIX}${w.op} ${w.sid} ${b64(w.data)}`;
}

// ---------------------------------------------------------------- crypto

function concat(...parts: Bytes[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

async function sha256(...parts: Bytes[]): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", concat(...parts)));
}

function equal(a: Bytes, b: Bytes): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!;
  return d === 0;
}

export interface KeyPair {
  priv: CryptoKey;
  pub: Bytes;
}

export async function newKeyPair(): Promise<KeyPair> {
  const kp = (await crypto.subtle.generateKey({ name: "X25519" }, false, ["deriveBits"])) as CryptoKeyPair;
  return { priv: kp.privateKey, pub: new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey)) };
}

export function commitTo(pubA: Bytes): Promise<Bytes> {
  return sha256(enc.encode("honk-e2e v1 commit\0"), pubA);
}

export interface Keys {
  a2b: CryptoKey;
  b2a: CryptoKey;
  /** The code side "a" shows (and "b" types), and the code side "b" shows. Two codes, so
   *  nobody can just type the code on their own screen. */
  codeA: string;
  codeB: string;
  /** The transcript so far. */
  t: Bytes;
}

/**
 * The keys and the code for a chat. `a` is the side that sent the commit. Throws for a
 * peer key that gives an all-zero secret (a small-order point).
 */
export async function deriveKeys(sid: string, priv: CryptoKey, pubA: Bytes, pubB: Bytes, peer: Bytes): Promise<Keys> {
  const peerKey = await crypto.subtle.importKey("raw", peer, { name: "X25519" }, false, []);
  const s = new Uint8Array(await crypto.subtle.deriveBits({ name: "X25519", public: peerKey }, priv, 256));
  if (s.every((x) => x === 0)) throw new Error("bad peer key");
  const t = await sha256(enc.encode("honk-e2e v1 transcript\0"), enc.encode(sid), pubA, pubB);
  const ikm = await crypto.subtle.importKey("raw", s, "HKDF", false, ["deriveBits"]);
  const bits = async (label: string, n: number) =>
    new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: HKDF_SALT, info: concat(enc.encode(`${label}\0`), t) }, ikm, n));
  const aes = async (info: string) =>
    crypto.subtle.importKey("raw", await bits(info, 256), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  const code = async (info: string) => {
    const c = await bits(info, 64);
    const digits = (new DataView(c.buffer).getBigUint64(0) % 1_000_000n).toString().padStart(6, "0");
    return `${digits.slice(0, 3)} ${digits.slice(3)}`;
  };
  return { a2b: await aes("honk-e2e v1 a2b"), b2a: await aes("honk-e2e v1 b2a"), codeA: await code("honk-e2e v1 code a"), codeB: await code("honk-e2e v1 code b"), t };
}

/**
 * "end" is the authenticated close: an encrypted line, so the server can't forge it.
 * "gh" carries the honk keys: "id K", "confirm MAC", "vouch?", "novouch", "vouch+ PART", "vouch PART".
 */
export type PlainKind = "message" | "action" | "end" | "gh";
const KIND_BYTE: Record<PlainKind, number> = { message: 0, action: 1, end: 2, gh: 3 };

function nonce(counter: bigint): Bytes {
  const iv = new Uint8Array(12);
  new DataView(iv.buffer).setBigUint64(4, counter);
  return iv;
}

function aad(sid: string, dir: "a2b" | "b2a", counter: Bytes): Bytes {
  return concat(enc.encode(`honk-e2e v1 m ${sid} ${dir}\0`), counter);
}

export async function seal(key: CryptoKey, sid: string, dir: "a2b" | "b2a", counter: bigint, kind: PlainKind, text: string): Promise<Bytes> {
  const ctr = new Uint8Array(8);
  new DataView(ctr.buffer).setBigUint64(0, counter);
  const plain = concat(new Uint8Array([KIND_BYTE[kind]]), enc.encode(text));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce(counter), additionalData: aad(sid, dir, ctr) }, key, plain));
  return concat(ctr, ct);
}

/** Undefined when the tag does not match or the text is not UTF-8. */
export async function open(key: CryptoKey, sid: string, dir: "a2b" | "b2a", data: Bytes): Promise<{ counter: bigint; kind: PlainKind; text: string } | undefined> {
  const ctr = data.slice(0, 8);
  const counter = new DataView(ctr.buffer).getBigUint64(0);
  let plain: Bytes;
  try {
    plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce(counter), additionalData: aad(sid, dir, ctr) }, key, data.slice(8)));
  } catch {
    return undefined;
  }
  const kind = (["message", "action", "end", "gh"] as const)[plain[0]!];
  if (!kind) return undefined;
  try {
    return { counter, kind, text: dec.decode(plain.slice(1)) };
  } catch {
    return undefined;
  }
}

/** The most text bytes one encrypted line holds, for a PRIVMSG with `room` bytes of text. */
export function maxPlainBytes(room: number): number {
  const overhead = PREFIX.length + "m ".length + SID_LEN + 1;
  return Math.floor(((room - overhead) * 3) / 4) - 8 - 16 - 1;
}

/** `text` cut into pieces of at most `max` UTF-8 bytes, never inside a character. */
export function cutUtf8(text: string, max: number): string[] {
  const out: string[] = [];
  let cur = "";
  let bytes = 0;
  for (const ch of text) {
    const n = enc.encode(ch).length;
    if (bytes + n > max && cur) {
      out.push(cur);
      cur = "";
      bytes = 0;
    }
    cur += ch;
    bytes += n;
  }
  if (cur) out.push(cur);
  return out;
}

// ---------------------------------------------------------------- sessions

/**
 * The state of the chat with one nick. Every state blocks plain text to that nick:
 * a DM that has a session never sends plain text until /secure off.
 */
type State =
  | "offered" // b: got a commit; waiting for the user to accept
  | "sent-commit" // a: waiting for the key
  | "sent-key" // b: waiting for the open
  | "deriving" // both: computing keys; nothing may be confirmed yet
  | "identify" // both: one-time keys done; trading honk keys and confirm lines
  | "verify" // both: keys ready; the user must type the code the peer reads aloud
  | "secure"
  | "closed"; // ended, failed, or restored after a restart: waiting for /secure or /secure off

interface Sess {
  /** The peer's nick as it is now. It follows a nick change (rename). */
  nick: string;
  role: "a" | "b";
  sid: string;
  state: State;
  kp?: KeyPair;
  peerCommit?: Uint8Array<ArrayBuffer>;
  ownCommit?: Uint8Array<ArrayBuffer>;
  keys?: Keys;
  sendCtr: bigint;
  recvCtr: bigint; // the last one accepted, -1 before any
  held: { kind: "message" | "action"; text: string }[];
  queue: Promise<void>;
  /** When an offer came: an offer expires (OFFER_TTL_MS). */
  at: number;
  /** A new request while this chat is encrypted: kept apart, so it can't end the chat. */
  pendingOffer?: { sid: string; commit: Uint8Array<ArrayBuffer>; at: number };
  /** Why the chat is closed, for the refusal note. */
  closedWhy?: string;
  /** True for a session made by someone else's line, not by the user: it counts toward MAX_UNASKED. */
  unasked?: boolean;
  unknownSidNoted?: string;
  /** The peer's one-time public key, for the honk-key step. */
  peerEph?: Bytes;
  /** The honk-key step of this chat. */
  id?: IdState;
  /** Restored after a restart: the peer may still have this chat. */
  restored?: boolean;
  /** Until then, a new chat from the peer is accepted without /secure (it replaces a lost one). */
  rejoinUntil?: number;
  /** The last lines you sent in this chat, to send again when the peer's honk lost them. */
  sent?: { ctr: bigint; kind: "message" | "action"; text: string }[];
  /** Lines to send again once this chat is encrypted. */
  resend?: { kind: "message" | "action"; text: string }[];
}

interface IdState {
  /** The peer's honk key, from its "id" line. */
  peerKey?: Bytes;
  stage2?: Stage2;
  /** Pieces of the peer's vouch so far, and whether a line went missing meanwhile. */
  parts: string;
  lost?: boolean;
  /** A good vouch: GitHub user `login` (numeric `person`) vouches for the peer's honk key. */
  vouched?: { person: string; login: string };
  /** Waiting for "/trust <login>". */
  pending?: boolean;
  /** A loud warning is open: only the code works. */
  warning?: boolean;
  /** The note to repeat for /secure while the user decides. */
  prompt?: string;
  /** How the chat was verified, for /secure. */
  verified?: string;
}

/** What the sessions need from the manager. */
export interface SecureHost {
  /** Sends one PRIVMSG with `text` to `peer`. False when it could not go out. */
  sendRaw(serverId: string, peer: string, text: string): boolean;
  /** Bytes of text a PRIVMSG to `peer` can hold. */
  room(serverId: string, peer: string): number;
  /** A Line from the peer (self false) or from you (self true), flagged encrypted, never logged. */
  showChat(serverId: string, peer: string, kind: "message" | "action", text: string, self: boolean): void;
  /** A honk note in the DM. */
  note(serverId: string, peer: string, text: string, kind?: "system" | "error"): void;
  /** `nick` folded with the server's casemapping as it is now. */
  fold(serverId: string, nick: string): string;
  /** The DMs that must stay encrypted, to keep across a restart. Never keys. */
  save?(entries: SavedSession[]): void;
  now?(): number;
  /** This honk's honk key. A new one in memory when left out (tests). */
  honkKey?(): Promise<HonkKey>;
  /** The honk keys you trust. In memory when left out. */
  trust?: TrustStore;
  /** Your own nick on `serverId`, for the confirm line. */
  me?(serverId: string): string;
  /** "Verify with GitHub". */
  github?: GithubHost;
}

/** What "Verify with GitHub" needs. Tests pass fakes. */
export interface GithubHost {
  /** Your vouch packed for the wire (packVouch), or undefined before /secure github. */
  vouch(): string | undefined;
  /** The user with this numeric id now. Throws a short reason when GitHub can't answer. */
  userById?(id: number): Promise<{ login: string }>;
  /** Whether GitHub lists `blob` for `login`. Throws a short reason when GitHub can't answer. */
  listsKey?(login: string, blob: Uint8Array<ArrayBuffer>): Promise<"signing" | "login" | undefined>;
}

/** What is kept on disk: which DMs must stay encrypted. */
export interface SavedSession {
  serverId: string;
  nick: string;
  sid: string;
}

const MAX_HELD = 100;
/** Sessions that other people started, per server, before more requests are dropped. */
const MAX_UNASKED = 20;
const OFFER_TTL_MS = 10 * 60_000;
/** How long a restarted honk waits for the peer's new chat. */
const REJOIN_MS = 2 * 60_000;
/** A chat restarts itself at most this often, so two honks can't loop. */
const RESTART_GAP_MS = 30_000;
/** Lines kept per chat to send again after the peer lost them. */
const MAX_SENT = 50;
/** "nochat" with this counter: "I am starting a new chat myself". */
const STARTING = 2n ** 64n - 1n;

function newSid(): string {
  return b64(crypto.getRandomValues(new Uint8Array(9)));
}

function compare(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

/** "045 433", "045433" or "045-433" -> "045433"; anything else -> undefined. */
export function typedCode(arg: string): string | undefined {
  const digits = arg.replace(/[\s-]/g, "");
  return /^\d{6}$/.test(digits) ? digits : undefined;
}

export class SecureDms {
  /** Per server. Looked up by folding each nick now, so a casemapping change can't lose one. */
  private sessions = new Map<string, Sess[]>();
  /** True only while this module sends its own line, so the send gate lets it through. */
  sending = false;
  /** The last error a job threw, for tests. */
  lastError: unknown;

  private honkKey: Promise<HonkKey>;
  /** When a chat with this peer last restarted itself, so two honks can't loop. */
  private lastRejoin = new Map<string, number>();
  private trust: TrustStore;

  constructor(private readonly host: SecureHost) {
    this.honkKey = host.honkKey?.() ?? memoryHonkKey();
    this.trust = host.trust ?? memoryTrust();
  }

  /** The honk key, the trust file and GitHub (the config is read after the manager is made). */
  setIdentity(honkKey: Promise<HonkKey>, trust: TrustStore, github?: GithubHost): void {
    this.honkKey = honkKey;
    this.trust = trust;
    this.host.github = github;
  }

  private now(): number {
    return this.host.now?.() ?? Date.now();
  }

  private list(serverId: string): Sess[] {
    let l = this.sessions.get(serverId);
    if (!l) this.sessions.set(serverId, (l = []));
    return l;
  }

  private get(serverId: string, peer: string): Sess | undefined {
    const key = this.host.fold(serverId, peer);
    return this.sessions.get(serverId)?.find((s) => this.host.fold(serverId, s.nick) === key);
  }

  private put(serverId: string, s: Sess): void {
    const l = this.list(serverId);
    const key = this.host.fold(serverId, s.nick);
    const i = l.findIndex((x) => this.host.fold(serverId, x.nick) === key);
    if (i >= 0) l[i] = s;
    else l.push(s);
    this.persist();
  }

  private drop(serverId: string, s: Sess): void {
    const l = this.list(serverId);
    const i = l.indexOf(s);
    if (i >= 0) l.splice(i, 1);
    this.persist();
  }

  private current(serverId: string, s: Sess): boolean {
    return this.sessions.get(serverId)?.includes(s) === true;
  }

  private persist(): void {
    if (!this.host.save) return;
    const out: SavedSession[] = [];
    for (const [serverId, l] of this.sessions) {
      // Only chats that had keys: an unanswered request leaves nothing behind.
      for (const s of l) if (s.state === "verify" || s.state === "secure" || (s.state === "closed" && !s.unasked)) out.push({ serverId, nick: s.nick, sid: s.sid });
    }
    this.host.save(out);
  }

  /** After a restart: these DMs refuse plain text until /secure or /secure off. */
  restore(entries: readonly SavedSession[]): void {
    for (const e of entries) {
      if (this.get(e.serverId, e.nick)) continue;
      this.list(e.serverId).push(this.fresh(e.nick, "a", e.sid, "closed", { restored: true, closedWhy: "This chat was encrypted before honk restarted, and its keys are gone." }));
    }
  }

  private fresh(nick: string, role: "a" | "b", sid: string, state: State, extra: Partial<Sess> = {}): Sess {
    return { nick, role, sid, state, sendCtr: 0n, recvCtr: -1n, held: [], queue: Promise.resolve(), at: this.now(), ...extra };
  }

  /** Runs `job` after the earlier jobs of this chat, so lines go and come in order. */
  private run(s: Sess, job: () => Promise<void>): void {
    s.queue = s.queue.then(job).catch((e: unknown) => {
      this.lastError = e;
    });
  }

  /** Sends a protocol line through the gate. */
  private raw(serverId: string, peer: string, text: string): boolean {
    this.sending = true;
    try {
      return this.host.sendRaw(serverId, peer, text);
    } finally {
      this.sending = false;
    }
  }

  /** True when plain text must not go to `peer`: the DM has a session in any state. */
  required(serverId: string, peer: string): boolean {
    return this.get(serverId, peer) !== undefined;
  }

  /** For tests and the status: the state, or undefined. */
  state(serverId: string, peer: string): State | undefined {
    return this.get(serverId, peer)?.state;
  }

  /** The peer changed nick (or the DM was renamed): the chat and its rule follow. */
  rename(serverId: string, from: string, to: string): void {
    const s = this.get(serverId, from);
    if (!s) return;
    const samePerson = this.host.fold(serverId, from) === this.host.fold(serverId, to);
    const other = samePerson ? undefined : this.get(serverId, to);
    if (other) this.drop(serverId, other);
    s.nick = to;
    if (!samePerson) {
      // The old nick may now belong to someone else: plain text to it stays blocked too,
      // until the user decides.
      this.list(serverId).push(this.fresh(from, "a", s.sid, "closed", { closedWhy: `${from} is now ${to}. The encrypted chat moved with them.` }));
      if (s.state === "secure" || s.state === "verify") this.host.note(serverId, to, `${from} is now ${to}. The encrypted chat goes on: only the person with the keys can read it.`);
    }
    this.persist();
  }

  /** /secure, /secure 045433, /secure off, typed in the DM with `peer`. */
  command(serverId: string, peer: string, arg: string): void {
    const s = this.get(serverId, peer);
    const note = (t: string, kind?: "system" | "error") => this.host.note(serverId, peer, t, kind);
    if (arg === "off") {
      if (!s) return note("This chat is not encrypted.");
      this.drop(serverId, s);
      this.sendEnd(serverId, peer, s);
      return note("Encryption is off. Lines you type here now go in plain text.");
    }
    if (arg === "ok") {
      return note(`Type the code ${peer} reads to you, such as /secure 045433. honk checks it against its own.`, "error");
    }
    const code = typedCode(arg);
    if (code !== undefined) {
      if (s?.state === "identify") return note("Wait a moment: honk is still checking who this is.", "error");
      if (!s || s.state !== "verify" || !s.keys) return note("There is no code to check now. Type /secure to start.", "error");
      const mine = (s.role === "a" ? s.keys.codeA : s.keys.codeB).replace(" ", "");
      const theirs = (s.role === "a" ? s.keys.codeB : s.keys.codeA).replace(" ", "");
      if (code === mine) return note(`${this.ownCode(s)} is YOUR code: read it to ${peer}. Type the code ${peer} reads to you.`, "error");
      if (code !== theirs) {
        return note(`That is not ${peer}'s code for this chat. Nothing changed. If ${peer} reads a different code, someone may be in the middle: type /secure off.`, "error");
      }
      const v = s.id?.vouched;
      this.remember(serverId, peer, s, v ? { person: v.person, name: v.login, how: "github" } : { person: `code:${serverId}:${this.host.fold(serverId, peer)}`, name: peer, how: "code" });
      return this.toSecure(serverId, peer, s, "the codes match", `Encrypted. The codes match. honk remembers ${peer}'s honk key, so the next chat needs no code.`);
    }
    const trustArg = /^trust(?:\s+(\S+))?$/.exec(arg);
    if (trustArg) {
      const id = s?.id;
      if (!s || s.state !== "verify" || !id?.vouched || !id.pending) return note("There is no GitHub name to trust now.", "error");
      if (id.warning) return note(`Not while a warning is open. Compare the code with ${peer} by phone instead.`, "error");
      if (trustArg[1]?.toLowerCase() !== id.vouched.login.toLowerCase()) return note(`Type the name to trust it: /trust ${id.vouched.login}`, "error");
      this.remember(serverId, peer, s, { person: id.vouched.person, name: id.vouched.login, how: "github" });
      return this.toSecure(serverId, peer, s, `GitHub user ${id.vouched.login}, trusted by you`, `Encrypted. You trust ${peer}'s honk as GitHub user ${id.vouched.login}. The next chat needs no code.`);
    }
    if (arg !== "") return note("Usage: /secure, /secure <code>, /secure off, /trust <name>", "error");
    if (s?.pendingOffer && (s.state === "secure" || s.state === "verify")) {
      const offer = s.pendingOffer;
      this.sendEnd(serverId, peer, s);
      const b = this.fresh(peer, "b", offer.sid, "offered", { peerCommit: offer.commit, queue: s.queue });
      this.put(serverId, b);
      return this.accept(serverId, peer, b);
    }
    if (s?.state === "offered") {
      if (this.now() - s.at > OFFER_TTL_MS) {
        this.drop(serverId, s);
        note(`${peer}'s request expired. Starting a new one.`);
        return this.start(serverId, peer);
      }
      return this.accept(serverId, peer, s);
    }
    if (s && s.state !== "closed") return note(this.describe(peer, s));
    // The peer may still have the chat this honk lost: tell it a new one is coming, so it
    // takes the new one without asking.
    if (s?.restored) {
      this.sendNochat(serverId, peer, s.sid, STARTING);
      note(`Asked ${peer} for a new encrypted chat. If ${peer}'s honk still has the old one, it accepts by itself. If not, ${peer} accepts with /secure.`);
      return this.start(serverId, peer, { resend: [] });
    }
    this.start(serverId, peer);
  }

  private sendNochat(serverId: string, peer: string, sid: string, counter: bigint): void {
    const data = new Uint8Array(8);
    new DataView(data.buffer).setBigUint64(0, counter);
    this.raw(serverId, peer, formatWire({ op: "nochat", sid, data }));
  }

  /**
   * The peer says it cannot read chat `sid` from `counter` on: its honk restarted. Not
   * authenticated, so it can only end the chat and start a new one, never send plain text.
   */
  private nochat(serverId: string, peer: string, s: Sess, counter: bigint): void {
    const live = s.state === "identify" || s.state === "verify" || s.state === "secure";
    if (!s.keys || !live || (counter !== STARTING && counter > s.sendCtr)) return;
    const key = this.seenKey(serverId, peer);
    const last = this.lastRejoin.get(key);
    const resend = counter === STARTING ? [] : (s.sent ?? []).filter((x) => x.ctr >= counter).map(({ kind, text }) => ({ kind, text }));
    if (last !== undefined && this.now() - last < RESTART_GAP_MS) {
      return this.close(serverId, peer, s, `${peer}'s honk lost the encrypted chat again. Type /secure to start a new one.`, "error");
    }
    this.lastRejoin.set(key, this.now());
    const lines = resend.length ? ` ${resend.length} line${resend.length === 1 ? "" : "s"} ${peer} could not read will be sent again once it is encrypted.` : "";
    if (counter === STARTING) {
      if (s.pendingOffer) {
        const offer = s.pendingOffer;
        const b = this.fresh(peer, "b", offer.sid, "offered", { peerCommit: offer.commit, queue: s.queue });
        this.put(serverId, b);
        this.host.note(serverId, peer, `${peer}'s honk restarted and lost the encrypted chat. Accepting its new one.`);
        return this.accept(serverId, peer, b);
      }
      this.put(serverId, this.fresh(peer, "a", s.sid, "closed", { queue: s.queue, rejoinUntil: this.now() + REJOIN_MS, closedWhy: `${peer}'s honk restarted and lost the encrypted chat. It is starting a new one.` }));
      return this.host.note(serverId, peer, `${peer}'s honk restarted and lost the encrypted chat. Waiting for its new one.`);
    }
    this.host.note(serverId, peer, `${peer}'s honk lost the encrypted chat (did ${peer} restart honk?). Starting a new one.${lines}`);
    this.start(serverId, peer, { resend, queue: s.queue });
  }

  /** Ends the chat on the peer's side too: encrypted when there are keys, so it can't be forged. */
  private sendEnd(serverId: string, peer: string, s: Sess): void {
    if (s.keys && (s.state === "secure" || s.state === "verify" || s.state === "identify")) {
      const keys = s.keys;
      const dir = s.role === "a" ? "a2b" : "b2a";
      const ctr = s.sendCtr++;
      this.run(s, async () => {
        const data = await seal(dir === "a2b" ? keys.a2b : keys.b2a, s.sid, dir, ctr, "end", "");
        this.raw(serverId, peer, formatWire({ op: "m", sid: s.sid, data }));
      });
    } else if (s.state !== "closed") {
      this.raw(serverId, peer, formatWire({ op: "end", sid: s.sid }));
    }
  }

  private describe(peer: string, s: Sess): string {
    switch (s.state) {
      case "offered":
        return `${peer} asks for an encrypted chat. Type /secure to accept, or /secure off to say no.`;
      case "sent-commit":
        return `Waiting for ${peer} to accept. They type /secure in this chat.`;
      case "sent-key":
      case "deriving":
        return `Waiting for ${peer}'s honk to answer.`;
      case "identify":
        return `Checking who ${peer} is...`;
      case "verify":
        return s.id?.prompt ?? `Checking who ${peer} is...`;
      case "secure":
        return `Encrypted. Lines marked [encrypted] are from ${peer}'s honk. Verified: ${s.id?.verified ?? "the codes match"}. Your code, if ${peer} asks: ${this.ownCode(s)}.`;
      case "closed":
        return `${s.closedWhy ?? "The encrypted chat ended."} Nothing you type here is sent until you type /secure (start again) or /secure off (plain text).`;
    }
  }

  private start(serverId: string, peer: string, extra: Partial<Sess> = {}): void {
    const s = this.fresh(peer, "a", newSid(), "sent-commit", extra);
    this.put(serverId, s);
    this.run(s, async () => {
      const kp = await newKeyPair();
      const commit = await commitTo(kp.pub);
      if (!this.current(serverId, s) || s.state !== "sent-commit") return;
      s.kp = kp;
      s.ownCommit = commit;
      this.raw(serverId, peer, formatWire({ op: "commit", sid: s.sid, data: commit }));
      // A chat that replaces a lost one is accepted without /secure.
      if (!extra.resend) this.host.note(serverId, peer, `Asked ${peer} for an encrypted chat. They accept with /secure.`);
    });
  }

  private accept(serverId: string, peer: string, s: Sess): void {
    s.state = "sent-key";
    s.unasked = false;
    this.run(s, async () => {
      const kp = await newKeyPair();
      if (!this.current(serverId, s) || s.state !== "sent-key") return;
      s.kp = kp;
      this.raw(serverId, peer, formatWire({ op: "key", sid: s.sid, data: kp.pub }));
      this.host.note(serverId, peer, `Accepted. Waiting for ${peer}'s honk.`);
    });
  }

  private close(serverId: string, peer: string, s: Sess, why: string, kind: "system" | "error" = "system"): void {
    s.state = "closed";
    s.closedWhy = why;
    s.keys = undefined;
    s.kp = undefined;
    s.held = [];
    s.pendingOffer = undefined;
    this.persist();
    this.host.note(serverId, peer, this.describe(peer, s), kind);
  }

  private unaskedCount(serverId: string): number {
    return this.list(serverId).filter((s) => s.unasked).length;
  }

  /**
   * A PRIVMSG from `from` with the protocol's prefix. `self` is true for your own echo, or
   * a line another client of your account sent: those are dropped quietly.
   */
  incoming(serverId: string, from: string, text: string, self: boolean): void {
    if (self) return;
    const w = parseWire(text);
    if (!w) return; // Not a line honk understands: dropped, never shown as text.
    const s = this.get(serverId, from);
    const note = (t: string, kind?: "system" | "error") => this.host.note(serverId, from, t, kind);

    if (w.op === "commit") {
      if (!s) {
        if (this.unaskedCount(serverId) >= MAX_UNASKED) return;
        this.put(serverId, this.fresh(from, "b", w.sid, "offered", { peerCommit: w.data, unasked: true }));
        return note(`${from} asks for an encrypted chat. Type /secure to accept, or /secure off to say no.`);
      }
      switch (s.state) {
        case "sent-commit": {
          if (!s.ownCommit) return; // ours is not out yet; theirs is dropped, ours goes first
          const c = compare(s.ownCommit, w.data);
          if (c === 0) return this.close(serverId, from, s, `${from}'s request repeated yours exactly. Someone may be replaying lines.`, "error");
          if (c < 0) return; // both asked at once: the smaller commit stays "a"
          const b = this.fresh(from, "b", w.sid, "offered", { peerCommit: w.data, queue: s.queue });
          this.put(serverId, b);
          return this.accept(serverId, from, b);
        }
        case "secure":
        case "verify":
          s.pendingOffer = { sid: w.sid, commit: w.data, at: this.now() };
          return note(`${from} asks for a new encrypted chat. This one goes on. Type /secure to replace it.`);
        default: {
          // offered, sent-key, deriving, closed: the new request replaces it. Plain text stays blocked.
          const b = this.fresh(from, "b", w.sid, "offered", { peerCommit: w.data, queue: s.queue, unasked: s.unasked, resend: s.resend });
          this.put(serverId, b);
          if (s.state === "closed" && s.rejoinUntil !== undefined && this.now() <= s.rejoinUntil) {
            note(`${from}'s honk started a new encrypted chat to replace the lost one.`);
            return this.accept(serverId, from, b);
          }
          return note(`${from} asks for an encrypted chat. Type /secure to accept, or /secure off to say no.`);
        }
      }
    }

    if (w.op === "nochat") {
      if (s && s.sid === w.sid) this.nochat(serverId, from, s, new DataView(w.data.buffer).getBigUint64(0));
      return;
    }

    // An encrypted line this honk cannot read. Only a chat this honk itself had before it
    // restarted gets a "nochat": a bouncer sends each line to every client of the account,
    // and another honk there may have this chat. A "nochat" from this honk would end it.
    const restoredChat = s?.restored && s.state === "closed" && s.sid === w.sid;
    if (w.op === "m" && (!s || s.sid !== w.sid || restoredChat)) {
      if (!s) {
        if (this.unaskedCount(serverId) >= MAX_UNASKED) return;
        const closed = this.fresh(from, "a", w.sid, "closed", { unasked: true, unknownSidNoted: w.sid, closedWhy: `${from} sent an encrypted line from a chat this honk does not have. It may be another honk of yours on this account.` });
        this.put(serverId, closed);
        return note(this.describe(from, closed), "error");
      }
      if (s.unknownSidNoted === w.sid) return;
      s.unknownSidNoted = w.sid;
      if (restoredChat) {
        this.sendNochat(serverId, from, w.sid, w.data.slice(0, 8).reduce((n, b) => (n << 8n) | BigInt(b), 0n));
        s.rejoinUntil = this.now() + REJOIN_MS;
        return note(`${from} still has the encrypted chat this honk lost when it restarted. Asked ${from}'s honk to start a new one and send its lines again.`);
      }
      return note(`${from} sent an encrypted line from another chat, which this honk cannot read. It may be another honk of yours on this account. If not, type /secure to start again.`, "error");
    }
    if (!s || s.sid !== w.sid) return;

    switch (w.op) {
      case "key":
        if (s.role !== "a" || s.state !== "sent-commit" || !s.kp) return;
        s.state = "deriving";
        this.run(s, async () => {
          let keys: Keys;
          try {
            keys = await deriveKeys(s.sid, s.kp!.priv, s.kp!.pub, w.data, w.data);
          } catch {
            if (this.current(serverId, s) && s.state === "deriving") this.close(serverId, from, s, `${from}'s key is not valid.`, "error");
            return;
          }
          if (!this.current(serverId, s) || s.state !== "deriving") return;
          this.raw(serverId, from, formatWire({ op: "open", sid: s.sid, data: s.kp!.pub }));
          await this.toIdentify(serverId, from, s, keys, w.data);
        });
        return;
      case "open":
        if (s.role !== "b" || s.state !== "sent-key" || !s.kp || !s.peerCommit) return;
        s.state = "deriving";
        this.run(s, async () => {
          const ok = equal(await commitTo(w.data), s.peerCommit!);
          if (!this.current(serverId, s) || s.state !== "deriving") return;
          if (!ok) return this.close(serverId, from, s, `${from}'s key does not match what it promised. Someone may be in the middle.`, "error");
          let keys: Keys;
          try {
            keys = await deriveKeys(s.sid, s.kp!.priv, w.data, s.kp!.pub, w.data);
          } catch {
            if (this.current(serverId, s) && s.state === "deriving") this.close(serverId, from, s, `${from}'s key is not valid.`, "error");
            return;
          }
          if (!this.current(serverId, s) || s.state !== "deriving") return;
          await this.toIdentify(serverId, from, s, keys, w.data);
        });
        return;
      case "m":
        this.run(s, async () => {
          const live = () => s.state === "identify" || s.state === "verify" || s.state === "secure";
          if (!s.keys || !live()) return;
          const keys = s.keys;
          const dir = s.role === "a" ? "b2a" : "a2b";
          const got = await open(dir === "a2b" ? keys.a2b : keys.b2a, s.sid, dir, w.data);
          // The chat may have ended or been replaced while this line was decrypted.
          if (!this.current(serverId, s) || s.keys !== keys || !live()) return;
          if (!got || got.counter <= s.recvCtr) {
            return note(`A line from ${from} could not be read: it was changed, repeated, or out of order. It is not shown.`, "error");
          }
          const missing = got.counter - s.recvCtr - 1n;
          s.recvCtr = got.counter;
          if (missing > 0n) {
            note(`${missing} encrypted line${missing === 1n ? "" : "s"} from ${from} never arrived. The server may have dropped ${missing === 1n ? "it" : "them"}.`, "error");
            if (s.id?.parts) s.id.lost = true; // a vouch piece may be among them
          }
          if (got.kind === "end") return this.close(serverId, from, s, `${from} ended the encrypted chat.`);
          if (got.kind === "gh") return this.idLine(serverId, from, s, got.text);
          if (s.state !== "secure") {
            if (s.held.length < MAX_HELD) s.held.push({ kind: got.kind, text: got.text });
            else note(`${from} sent more than ${MAX_HELD} lines before you checked the code. The rest are dropped.`, "error");
            return;
          }
          this.host.showChat(serverId, from, got.kind, got.text, false);
        });
        return;
      case "end":
        // A plain end is not authenticated: it only cancels a request that has no keys yet.
        if (s.keys) return;
        if (s.state === "offered" || s.state === "sent-commit" || s.state === "sent-key" || s.state === "deriving") {
          this.close(serverId, from, s, `${from} said no to the encrypted chat.`);
        }
        return;
    }
  }

  /** One-time keys are done: trade honk keys under them. */
  private async toIdentify(serverId: string, peer: string, s: Sess, keys: Keys, peerEph: Bytes): Promise<void> {
    s.keys = keys;
    s.peerEph = peerEph;
    s.state = "identify";
    s.id = { parts: "" };
    let me: HonkKey;
    try {
      me = await this.honkKey;
    } catch (e) {
      return this.close(serverId, peer, s, `Your honk key could not be loaded: ${(e as Error).message}`, "error");
    }
    if (!this.current(serverId, s) || s.state !== "identify") return;
    this.sendCtl(serverId, peer, s, `id ${b64(me.pub)}`);
  }

  private ownCode(s: Sess): string {
    return s.keys ? (s.role === "a" ? s.keys.codeA : s.keys.codeB) : "";
  }

  private codeText(peer: string, s: Sess): string {
    return `Read this code to ${peer} by voice or another app, not in this chat: ${this.ownCode(s)}. Then type the code ${peer} reads to you: /secure <code>.`;
  }

  private toSecure(serverId: string, peer: string, s: Sess, how: string, text: string): void {
    s.state = "secure";
    if (s.id) {
      s.id.verified = how;
      s.id.pending = undefined;
      s.id.prompt = undefined;
    }
    this.persist();
    this.host.note(serverId, peer, text);
    for (const h of s.held.splice(0)) this.host.showChat(serverId, peer, h.kind as "message" | "action", h.text, false);
    const again = s.resend?.splice(0) ?? [];
    for (const r of again) this.sendPieces(serverId, peer, s, r.kind, r.text, false);
    if (again.length) this.host.note(serverId, peer, `Sent ${again.length} line${again.length === 1 ? "" : "s"} again that ${peer}'s honk lost.`);
  }

  private seenKey(serverId: string, peer: string): string {
    return `${serverId} ${this.host.fold(serverId, peer)}`;
  }

  /** Trusts the peer's honk key from now on, and remembers who is behind this nick. */
  private remember(serverId: string, peer: string, s: Sess, who: { person: string; name: string; how: "github" | "code" }): void {
    const file = this.trust.read();
    file.keys[b64(s.id!.peerKey!)] = { ...who, since: new Date(this.now()).toISOString().slice(0, 10) };
    file.seen[this.seenKey(serverId, peer)] = who.person;
    this.trust.write(file);
  }

  /** An encrypted control line of this chat ("gh"), in order with the rest. */
  private sendCtl(serverId: string, peer: string, s: Sess, text: string): void {
    const keys = s.keys!;
    const dir = s.role === "a" ? "a2b" : "b2a";
    const ctr = s.sendCtr++;
    this.run(s, async () => {
      const data = await seal(dir === "a2b" ? keys.a2b : keys.b2a, s.sid, dir, ctr, "gh", text);
      this.raw(serverId, peer, formatWire({ op: "m", sid: s.sid, data }));
    });
  }

  /** A "gh" line from `peer`. Runs inside the chat's queue. */
  private async idLine(serverId: string, peer: string, s: Sess, text: string): Promise<void> {
    const id = (s.id ??= { parts: "" });
    const note = (t: string, kind?: "system" | "error") => this.host.note(serverId, peer, t, kind);
    const [word, arg] = text.split(" ", 2) as [string, string | undefined];

    if (word === "id" && s.state === "identify" && !id.peerKey) {
      const key = arg ? new Uint8Array(Buffer.from(arg, "base64url")) : undefined;
      const me = await this.honkKey;
      if (!key || key.length !== 32 || b64(key) !== arg || equal(key, me.pub)) {
        return this.close(serverId, peer, s, `${peer}'s honk key is not valid.`, "error");
      }
      let st2: Stage2;
      try {
        st2 = await deriveStage2(s.role, s.keys!.t, s.kp!.priv, s.peerEph!, me, key);
      } catch {
        return this.close(serverId, peer, s, `${peer}'s honk key is not valid.`, "error");
      }
      if (!this.current(serverId, s) || s.state !== "identify") return;
      id.peerKey = key;
      id.stage2 = st2;
      s.keys = { ...s.keys!, a2b: st2.a2b, b2a: st2.b2a, t: st2.t2 };
      s.kp = undefined; // The one-time private key is not needed any more.
      const myNick = this.host.fold(serverId, this.host.me?.(serverId) ?? "");
      const mac = await makeConfirm(st2, s.role, myNick, this.host.fold(serverId, peer));
      this.sendCtl(serverId, peer, s, `confirm ${b64(mac)}`);
      return;
    }
    if (word === "confirm" && s.state === "identify" && id.stage2 && arg) {
      const myNick = this.host.fold(serverId, this.host.me?.(serverId) ?? "");
      const ok = await checkConfirm(id.stage2, s.role === "a" ? "b" : "a", new Uint8Array(Buffer.from(arg, "base64url")), this.host.fold(serverId, peer), myNick);
      if (!this.current(serverId, s) || s.state !== "identify") return;
      if (!ok) {
        return this.close(serverId, peer, s, `${peer}'s confirm line did not match. Someone may be passing this chat on under another nick, or a nick changed during the handshake. Type /secure to try again.`, "error");
      }
      s.state = "verify";
      this.persist();
      return this.decide(serverId, peer, s);
    }
    if (word === "vouch?" && (s.state === "verify" || s.state === "secure")) {
      const v = this.host.github?.vouch();
      if (!v) this.sendCtl(serverId, peer, s, "novouch");
      else {
        const max = Math.max(32, Math.floor((maxPlainBytes(this.host.room(serverId, peer)) - 8) / 4) * 4);
        for (let i = 0; i < v.length; i += max) this.sendCtl(serverId, peer, s, `${i + max >= v.length ? "vouch" : "vouch+"} ${v.slice(i, i + max)}`);
      }
      if (s.state === "secure") note(`${peer}'s honk does not know you yet. If ${peer} asks, read this code to ${peer}: ${this.ownCode(s)}.`);
      return;
    }
    if (s.state !== "verify" || id.pending || id.verified) return;
    if (word === "novouch") return this.fallback(serverId, peer, s, `${peer} has no GitHub vouch.`);
    if ((word === "vouch+" || word === "vouch") && arg && /^[A-Za-z0-9_-]+$/.test(arg)) {
      id.parts += arg;
      if (id.parts.length > 8192) id.parts = "";
      if (word === "vouch+") return;
      const packed = id.parts;
      id.parts = "";
      if (id.lost) {
        id.lost = false;
        return this.fallback(serverId, peer, s, `A line of ${peer}'s GitHub vouch was lost on the way.`);
      }
      void this.checkVouch(serverId, peer, s, packed);
    }
  }

  /** Confirmed: is the peer's honk key one you trust? If not, ask for its vouch. */
  private decide(serverId: string, peer: string, s: Sess): void {
    const id = s.id!;
    const file = this.trust.read();
    const known = file.keys[b64(id.peerKey!)];
    if (known) {
      const before = file.seen[this.seenKey(serverId, peer)];
      if (before && before !== known.person) this.host.note(serverId, peer, `Note: the nick ${peer} was someone else before. This honk key is ${known.name}'s.`);
      file.seen[this.seenKey(serverId, peer)] = known.person;
      this.trust.write(file);
      const how = known.how === "github" ? `GitHub user ${known.name}, trusted ${known.since}` : `codes compared ${known.since}`;
      return this.toSecure(serverId, peer, s, how, `Encrypted. ${peer}'s honk key is one you trusted on ${known.since} (${known.how === "github" ? `GitHub user ${known.name}` : "codes compared"}). No code needed.`);
    }
    this.host.note(serverId, peer, `Checking who ${peer} is...`);
    this.sendCtl(serverId, peer, s, "vouch?");
  }

  /** No GitHub answer: the code, with a loud warning when this nick was someone known. */
  private fallback(serverId: string, peer: string, s: Sess, why: string): void {
    const id = s.id!;
    const before = this.trust.read().seen[this.seenKey(serverId, peer)];
    if (before) {
      id.warning = true;
      id.prompt = `Careful: ${peer} was ${this.personName(before)} before, and this is a honk key you do not know. ${why} This can mean someone else is using the nick ${peer}. Safest: call ${peer} and compare codes. ${this.codeText(peer, s)}`;
      return this.host.note(serverId, peer, id.prompt, "error");
    }
    id.prompt = `${why} ${this.codeText(peer, s)}`;
    this.host.note(serverId, peer, id.prompt);
  }

  private personName(person: string): string {
    const k = Object.values(this.trust.read().keys).find((x) => x.person === person);
    return k ? (k.how === "github" ? `GitHub user ${k.name}` : `the ${k.name} you compared codes with`) : person;
  }

  private async checkVouch(serverId: string, peer: string, s: Sess, packed: string): Promise<void> {
    const id = s.id!;
    const keys = s.keys;
    const still = () => this.current(serverId, s) && s.keys === keys && s.state === "verify" && !id.verified;
    const loud = (t: string) => {
      id.warning = true;
      id.prompt = `${t} ${this.codeText(peer, s)}`;
      this.host.note(serverId, peer, id.prompt, "error");
    };
    const v = unpackVouch(packed);
    if (!v || v.host !== "github.com") return loud(`${peer}'s GitHub vouch could not be read.`);
    const signer = await verifySshsig(v.sig, vouchMessage(id.peerKey!, v.host, v.id));
    if (!still()) return;
    if (!signer) return loud(`${peer}'s GitHub vouch is not signed for this honk key. Someone may be lying about who they are.`);
    const gh = this.host.github;
    let login: string;
    let kind: "signing" | "login" | undefined;
    try {
      login = (await (gh?.userById ?? githubUserById)(v.id)).login;
      kind = await (gh?.listsKey ?? githubListsKey)(login, signer);
    } catch (e) {
      if (still()) this.fallback(serverId, peer, s, `GitHub did not answer (${(e as Error).message}).`);
      return;
    }
    if (!still()) return;
    if (!kind) return loud(`GitHub user ${login} does not list the SSH key that signed ${peer}'s vouch. Someone may be lying about who they are.`);
    const person = `github.com:${v.id}`;
    id.vouched = { person, login };
    id.pending = true;
    const file = this.trust.read();
    const before = file.seen[this.seenKey(serverId, peer)];
    const what = `GitHub user ${login} (github.com/${login}, ${kind} key)`;
    if (before && before !== person) {
      return loud(`Careful: ${peer} was ${this.personName(before)} before. Now ${peer}'s honk is vouched for by ${what}. This can mean someone else is using the nick ${peer}. Safest: call ${peer} and compare codes, even if ${peer} told you about a new account.`);
    }
    const older = Object.values(file.keys).find((k) => k.person === person);
    id.prompt = older
      ? `${peer} has a new honk key (a new install?). ${what} vouches for it, as for the key you trusted on ${older.since}. Type /trust ${login}, or compare codes. ${this.codeText(peer, s)}`
      : `${peer}'s honk is vouched for by ${what}. Is that the ${peer} you know? Type /trust ${login}, or compare codes. ${this.codeText(peer, s)}`;
    this.host.note(serverId, peer, id.prompt);
  }

  /** /trust list and /untrust <name>, typed anywhere; notes go to `buffer`. */
  trustCommand(serverId: string, buffer: string, arg: string): void {
    const note = (t: string, kind?: "system" | "error") => this.host.note(serverId, buffer, t, kind);
    const file = this.trust.read();
    if (arg === "list") {
      const rows = Object.entries(file.keys).map(([k, v]) => `${v.name}  ${v.how === "github" ? v.person : "code compared"}  key ${k.slice(0, 10)}...  since ${v.since}`);
      return note(rows.length ? `Honk keys you trust:\n${rows.join("\n")}` : "You trust no honk keys yet.");
    }
    const name = /^untrust\s+(\S+)$/.exec(arg)?.[1]?.toLowerCase();
    if (!name) return note("Usage: /trust list, /untrust <name>", "error");
    const gone = Object.entries(file.keys).filter(([, v]) => v.name.toLowerCase() === name);
    if (!gone.length) return note(`You trust no honk key named ${name}. See /trust list.`, "error");
    const people = new Set(gone.map(([, v]) => v.person));
    for (const [k] of gone) delete file.keys[k];
    for (const [k, v] of Object.entries(file.seen)) if (people.has(v)) delete file.seen[k];
    this.trust.write(file);
    note(`Removed ${gone.length} honk key${gone.length === 1 ? "" : "s"} of ${name}. The next chat with them needs a code or /trust again.`);
  }

  /**
   * Text you typed for `peer`. Sends it encrypted when the chat is secure; otherwise says
   * why and sends nothing. Never plain text.
   */
  send(serverId: string, peer: string, kind: "message" | "action" | "notice", text: string): boolean {
    const s = this.get(serverId, peer);
    if (!s) return false;
    if (s.state !== "secure" || !s.keys) {
      this.host.note(serverId, peer, `Not sent. ${this.describe(peer, s)}`, "error");
      return false;
    }
    if (kind === "notice") {
      this.host.note(serverId, peer, "Not sent: /notice is not encrypted. Type /secure off first.", "error");
      return false;
    }
    this.sendPieces(serverId, peer, s, kind, text, true);
    return true;
  }

  /** `text` encrypted in lines that fit, shown as your own lines when `show`. */
  private sendPieces(serverId: string, peer: string, s: Sess, kind: "message" | "action", text: string, show: boolean): void {
    const max = maxPlainBytes(this.host.room(serverId, peer));
    const pieces = text.split("\n").flatMap((l) => cutUtf8(l, max));
    const keys = s.keys!;
    const dir = s.role === "a" ? "a2b" : "b2a";
    for (const piece of pieces) {
      const ctr = s.sendCtr++;
      if (show) this.host.showChat(serverId, peer, kind, piece, true);
      (s.sent ??= []).push({ ctr, kind, text: piece });
      if (s.sent.length > MAX_SENT) s.sent.shift();
      this.run(s, async () => {
        const data = await seal(dir === "a2b" ? keys.a2b : keys.b2a, s.sid, dir, ctr, kind, piece);
        if (!this.raw(serverId, peer, formatWire({ op: "m", sid: s.sid, data }))) {
          this.host.note(serverId, peer, `Not sent: "${piece.slice(0, 40)}". honk is not connected.`, "error");
        }
      });
    }
  }
}

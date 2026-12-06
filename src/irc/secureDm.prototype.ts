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
 *
 * Keys: s = X25519, t = SHA-256(label | sid | A | B), each key = HKDF-SHA256(s, salt t, info).
 * One key per direction, so a counter is a safe AES-GCM nonce. Keys stay in memory only.
 */

import { fetchGithubKeys, findKey, GITHUB_NAME_RE, type GithubKeys, keyLine, signedMessage, type TrustStore, verifySshsig } from "./githubVerify.prototype.ts";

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
  | { op: "end"; sid: string };

const SID_LEN = 12; // 9 random bytes in base64url
const WIRE_RE = /^\+honk-e2e 1 (commit|key|open|m|end) ([A-Za-z0-9_-]{12})(?: ([A-Za-z0-9_-]{1,700}))?$/;

export function isSecureLine(text: string): boolean {
  return text.startsWith(PREFIX);
}

function b64(bytes: Bytes): string {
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
  const data = unb64(rest, op === "m" ? undefined : 32);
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
  code: string;
  /** The transcript: what "Verify with GitHub" signs. */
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
  const bits = async (info: string, n: number) =>
    new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: t, info: enc.encode(info) }, ikm, n));
  const aes = async (info: string) =>
    crypto.subtle.importKey("raw", await bits(info, 256), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  const c = await bits("honk-e2e v1 code", 64);
  const n = new DataView(c.buffer).getBigUint64(0) % 1_000_000n;
  const digits = n.toString().padStart(6, "0");
  return { a2b: await aes("honk-e2e v1 a2b"), b2a: await aes("honk-e2e v1 b2a"), code: `${digits.slice(0, 3)} ${digits.slice(3)}`, t };
}

/**
 * "end" is the authenticated close: an encrypted line, so the server can't forge it.
 * "gh" carries "Verify with GitHub": "none", "name github:NAME", "sig+ PART", "sig PART".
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
  /** "Verify with GitHub" for this chat. */
  gh?: GhState;
}

interface GhState {
  /** The peer's GitHub name from its "name" line; null after "none". */
  peerName?: string | null;
  /** Pieces of the peer's signature so far. */
  parts: string;
  /** Proved, but you have not said yet that this name is the person you know. */
  pending?: { name: string; key: string; what: string };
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
  /** "Verify with GitHub": absent when the config has no "e2e" "github". */
  github?: GithubHost;
}

/** What "Verify with GitHub" needs. Tests pass fakes. */
export interface GithubHost {
  /** Your GitHub name, from the config's "e2e": {"github": ...}. */
  name: string;
  /** An sshsig of `message` with the config's "e2e" "signingKey". */
  sign(message: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>>;
  /** `name`'s keys on GitHub, fetched now. Throws a short reason when GitHub can't be read. */
  keys?(name: string): Promise<GithubKeys>;
  trust: TrustStore;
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

/** "ssh-ed25519 AAAA..." -> "ssh-ed25519". */
function keyType(line: string): string {
  return line.split(" ")[0]!;
}

/** "ssh-ed25519 AAAA... comment" -> "AAAA...", to compare keys. */
function keyBody(line: string): string {
  return line.trim().split(/\s+/)[1] ?? "";
}

export class SecureDms {
  /** Per server. Looked up by folding each nick now, so a casemapping change can't lose one. */
  private sessions = new Map<string, Sess[]>();
  /** True only while this module sends its own line, so the send gate lets it through. */
  sending = false;
  /** The last error a job threw, for tests. */
  lastError: unknown;

  constructor(private readonly host: SecureHost) {}

  /** Turns on "Verify with GitHub" (the config is read after the manager is made). */
  setGithub(github: GithubHost): void {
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
      this.list(e.serverId).push(this.fresh(e.nick, "a", e.sid, "closed", { closedWhy: "This chat was encrypted before honk restarted, and its keys are gone." }));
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
      if (!s || s.state !== "verify" || !s.keys) return note("There is no code to check now. Type /secure to start.", "error");
      if (code !== s.keys.code.replace(" ", "")) {
        return note(`That is not the code honk made for this chat. Nothing changed. If ${peer} reads a different code, someone may be in the middle: type /secure off.`, "error");
      }
      if (s.gh) s.gh.pending = undefined; // The code wins; the GitHub name stays untrusted.
      return this.toSecure(serverId, peer, s, "the codes match", `Encrypted. The codes match. Lines marked [encrypted] are from ${peer}'s honk.`);
    }
    if (arg === "trust") {
      const p = s?.gh?.pending;
      if (!s || s.state !== "verify" || !p) return note("There is no GitHub name to trust now.", "error");
      const file = this.host.github!.trust.read();
      const entry = (file.names[`github:${p.name}`] ??= { keys: [] });
      if (!entry.keys.includes(p.key)) entry.keys.push(p.key);
      file.seen[this.seenKey(serverId, peer)] = `github:${p.name}`;
      this.host.github!.trust.write(file);
      s.gh!.pending = undefined;
      return this.toSecure(serverId, peer, s, `${p.what}, trusted by you`, `Encrypted. You trust ${peer} as GitHub user ${p.name}. honk remembers it for the next chat.`);
    }
    if (arg !== "") return note("Usage: /secure, /secure <code>, /secure off, /trust", "error");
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
    this.start(serverId, peer);
  }

  /** Ends the chat on the peer's side too: encrypted when there are keys, so it can't be forged. */
  private sendEnd(serverId: string, peer: string, s: Sess): void {
    if (s.keys && (s.state === "secure" || s.state === "verify")) {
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
      case "verify":
        return `Read this code to ${peer} by voice or another app, not in this chat: ${s.keys!.code}. Then type the code ${peer} reads to you: /secure <code>.`;
      case "secure":
        return `Encrypted. Lines marked [encrypted] are from ${peer}'s honk. Verified: ${s.gh?.verified ?? "the codes match"}.`;
      case "closed":
        return `${s.closedWhy ?? "The encrypted chat ended."} Nothing you type here is sent until you type /secure (start again) or /secure off (plain text).`;
    }
  }

  private start(serverId: string, peer: string): void {
    const s = this.fresh(peer, "a", newSid(), "sent-commit");
    this.put(serverId, s);
    this.run(s, async () => {
      const kp = await newKeyPair();
      const commit = await commitTo(kp.pub);
      if (!this.current(serverId, s) || s.state !== "sent-commit") return;
      s.kp = kp;
      s.ownCommit = commit;
      this.raw(serverId, peer, formatWire({ op: "commit", sid: s.sid, data: commit }));
      this.host.note(serverId, peer, `Asked ${peer} for an encrypted chat. They accept with /secure.`);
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
          const b = this.fresh(from, "b", w.sid, "offered", { peerCommit: w.data, queue: s.queue, unasked: s.unasked });
          this.put(serverId, b);
          return note(`${from} asks for an encrypted chat. Type /secure to accept, or /secure off to say no.`);
        }
      }
    }

    if (!s || s.sid !== w.sid) {
      if (w.op !== "m") return;
      if (!s) {
        if (this.unaskedCount(serverId) >= MAX_UNASKED) return;
        const closed = this.fresh(from, "a", w.sid, "closed", { unasked: true, unknownSidNoted: w.sid, closedWhy: `${from} sent an encrypted line from a chat this honk does not have.` });
        this.put(serverId, closed);
        return note(this.describe(from, closed), "error");
      }
      if (s.unknownSidNoted === w.sid) return;
      s.unknownSidNoted = w.sid;
      return note(`${from} sent an encrypted line from another chat, which this honk cannot read. If ${from} restarted honk, type /secure to start again.`, "error");
    }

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
          this.toVerify(serverId, from, s, keys);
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
          this.toVerify(serverId, from, s, keys);
        });
        return;
      case "m":
        this.run(s, async () => {
          if (!s.keys || (s.state !== "verify" && s.state !== "secure")) return;
          const keys = s.keys;
          const dir = s.role === "a" ? "b2a" : "a2b";
          const got = await open(dir === "a2b" ? keys.a2b : keys.b2a, s.sid, dir, w.data);
          // The chat may have ended or been replaced while this line was decrypted.
          if (!this.current(serverId, s) || s.keys !== keys || (s.state !== "verify" && s.state !== "secure")) return;
          if (!got || got.counter <= s.recvCtr) {
            return note(`A line from ${from} could not be read: it was changed, repeated, or out of order. It is not shown.`, "error");
          }
          const missing = got.counter - s.recvCtr - 1n;
          s.recvCtr = got.counter;
          if (missing > 0n) note(`${missing} encrypted line${missing === 1n ? "" : "s"} from ${from} never arrived. The server may have dropped ${missing === 1n ? "it" : "them"}.`, "error");
          if (got.kind === "end") return this.close(serverId, from, s, `${from} ended the encrypted chat.`);
          if (got.kind === "gh") return this.ghLine(serverId, from, s, got.text);
          if (s.state === "verify") {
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

  private toVerify(serverId: string, peer: string, s: Sess, keys: Keys): void {
    s.keys = keys;
    s.state = "verify";
    s.gh = { parts: "" };
    this.persist();
    this.host.note(serverId, peer, this.describe(peer, s));
    // Both sides always say whether they verify with GitHub, so neither waits for nothing.
    const gh = this.host.github;
    this.sendCtl(serverId, peer, s, gh ? `name github:${gh.name.toLowerCase()}` : "none");
  }

  private toSecure(serverId: string, peer: string, s: Sess, how: string, text: string): void {
    s.state = "secure";
    if (s.gh) s.gh.verified = how;
    this.persist();
    this.host.note(serverId, peer, text);
    for (const h of s.held.splice(0)) this.host.showChat(serverId, peer, h.kind as "message" | "action", h.text, false);
  }

  private seenKey(serverId: string, peer: string): string {
    return `${serverId} ${this.host.fold(serverId, peer)}`;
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
  private ghLine(serverId: string, peer: string, s: Sess, text: string): void {
    const gh = this.host.github;
    const st = (s.gh ??= { parts: "" });
    if (s.state !== "verify") return; // Already verified, by the code or by GitHub.
    const note = (t: string, kind?: "system" | "error") => this.host.note(serverId, peer, t, kind);
    if (text === "none") {
      st.peerName = null;
      if (gh) note(`${peer} has not set up "Verify with GitHub", so compare the code.`);
      return;
    }
    const name = /^name github:(\S+)$/.exec(text)?.[1];
    if (name !== undefined) {
      if (st.peerName !== undefined || !GITHUB_NAME_RE.test(name)) return;
      st.peerName = name.toLowerCase();
      if (!gh) return; // Our "none" already told them.
      const keys = s.keys!;
      const msg = signedMessage(keys.t, s.role, gh.name, st.peerName);
      // Signing may wait for ssh-agent or a hardware touch: other lines of the chat go on.
      void gh.sign(msg).then(
        (sig) => {
          if (!this.current(serverId, s) || s.keys !== keys) return;
          const b64 = Buffer.from(sig).toString("base64url");
          const max = Math.max(32, Math.floor((maxPlainBytes(this.host.room(serverId, peer)) - 8) / 4) * 4);
          for (let i = 0; i < b64.length; i += max) this.sendCtl(serverId, peer, s, `${i + max >= b64.length ? "sig" : "sig+"} ${b64.slice(i, i + max)}`);
        },
        (e: unknown) => {
          if (!this.current(serverId, s) || s.keys !== keys) return;
          note(`honk could not sign with your SSH key: ${(e as Error).message}. Is it in ssh-agent (ssh-add)? Compare the code instead.`, "error");
        },
      );
      return;
    }
    const part = /^(sig\+?) ([A-Za-z0-9_-]+)$/.exec(text);
    if (!part || !gh || !st.peerName) return;
    st.parts += part[2]!;
    if (st.parts.length > 8192) st.parts = "";
    if (part[1] === "sig+") return;
    const sig = new Uint8Array(Buffer.from(st.parts, "base64url"));
    st.parts = "";
    void this.checkGithub(serverId, peer, s, st.peerName, sig);
  }

  private async checkGithub(serverId: string, peer: string, s: Sess, name: string, sig: Uint8Array<ArrayBuffer>): Promise<void> {
    const gh = this.host.github!;
    const keys = s.keys!;
    const note = (t: string, kind?: "system" | "error") => this.host.note(serverId, peer, t, kind);
    const still = () => this.current(serverId, s) && s.keys === keys && s.state === "verify";
    const peerRole = s.role === "a" ? "b" : "a";
    const signer = await verifySshsig(sig, signedMessage(keys.t, peerRole, name, gh.name));
    if (!still()) return;
    if (!signer) return note(`${peer}'s GitHub signature did not verify. Someone may be in the middle. Compare the code by phone.`, "error");
    let listed: GithubKeys;
    try {
      listed = await (gh.keys ?? fetchGithubKeys)(name);
    } catch (e) {
      if (still()) note(`GitHub did not answer (${(e as Error).message}), so compare the code instead.`, "error");
      return;
    }
    if (!still()) return;
    const kind = findKey(listed, signer);
    const key = keyLine(signer);
    if (!kind) return note(`${peer} signed with a key that GitHub does not list for ${name}. Someone may be in the middle. Compare the code by phone.`, "error");
    const what = `GitHub user ${name} (${kind === "signing" ? "signing key" : "login key"}, ${keyType(key)})`;
    const file = gh.trust.read();
    const full = `github:${name}`;
    const before = file.seen[this.seenKey(serverId, peer)];
    const entry = file.names[full];
    if (before && before !== full) {
      note(`Careful: ${peer} was ${before.replace("github:", "GitHub user ")} before, and now proves to be GitHub user ${name}. Type /trust only if you know why. Or compare the code.`, "error");
      s.gh!.pending = { name, key, what };
      return;
    }
    if (entry) {
      const allListed = new Set([...listed.signing, ...listed.login].map((l) => keyBody(l)));
      if (!entry.keys.some((k) => keyBody(k) === keyBody(key))) {
        if (!entry.keys.some((k) => allListed.has(keyBody(k)))) {
          return note(`${name}'s key changed, and the key you trusted is no longer on GitHub. honk does not use GitHub for this chat. Compare the code by phone.`, "error");
        }
        entry.keys.push(key);
        note(`${name} signed with a new key. The key you trusted is still on GitHub, so honk trusts this one too.`);
      }
      file.seen[this.seenKey(serverId, peer)] = full;
      gh.trust.write(file);
      return this.toSecure(serverId, peer, s, what, `Encrypted. ${peer} proved to be ${what}, whom you trusted before. No code needed.`);
    }
    s.gh!.pending = { name, key, what };
    note(`${peer} proved to be ${what}. Is that the ${peer} you know? Type /trust, or compare the code.`);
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
    const max = maxPlainBytes(this.host.room(serverId, peer));
    const pieces = text.split("\n").flatMap((l) => cutUtf8(l, max));
    const keys = s.keys;
    const dir = s.role === "a" ? "a2b" : "b2a";
    for (const piece of pieces) {
      const ctr = s.sendCtr++;
      this.host.showChat(serverId, peer, kind, piece, true);
      this.run(s, async () => {
        const data = await seal(dir === "a2b" ? keys.a2b : keys.b2a, s.sid, dir, ctr, kind, piece);
        if (!this.raw(serverId, peer, formatWire({ op: "m", sid: s.sid, data }))) {
          this.host.note(serverId, peer, `Not sent: "${piece.slice(0, 40)}". honk is not connected.`, "error");
        }
      });
    }
    return true;
  }
}

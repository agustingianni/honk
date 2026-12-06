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
  return { a2b: await aes("honk-e2e v1 a2b"), b2a: await aes("honk-e2e v1 b2a"), code: `${digits.slice(0, 3)} ${digits.slice(3)}` };
}

export type PlainKind = "message" | "action";
const KIND_BYTE: Record<PlainKind, number> = { message: 0, action: 1 };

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
  const kind = plain[0] === 0 ? "message" : plain[0] === 1 ? "action" : undefined;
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

type State =
  | "offered" // b: got a commit, waiting for the user to accept
  | "sent-commit" // a
  | "sent-key" // b
  | "verify" // both: keys ready, the code is not checked yet
  | "secure"
  | "closed"; // the peer ended it: nothing goes out until /secure off or /secure

interface Sess {
  role: "a" | "b";
  sid: string;
  state: State;
  kp?: KeyPair;
  peerCommit?: Bytes;
  ownCommit?: Bytes;
  keys?: Keys;
  sendCtr: bigint;
  recvCtr: bigint; // the last one accepted, -1 before any
  held: { kind: PlainKind; text: string }[];
  queue: Promise<void>;
  unknownSidNoted?: string;
}

/** What the sessions need from the manager. */
export interface SecureHost {
  /** Sends one PRIVMSG with `text` to `peer`. */
  sendRaw(serverId: string, peer: string, text: string): boolean;
  /** Bytes of text a PRIVMSG to `peer` can hold. */
  room(serverId: string, peer: string): number;
  /** A Line from the peer (self false) or from you (self true), never written to the Log. */
  showChat(serverId: string, peer: string, kind: PlainKind, text: string, self: boolean): void;
  /** A honk note in the DM. */
  note(serverId: string, peer: string, text: string, kind?: "system" | "error"): void;
  /** `nick` folded with the server's casemapping. */
  fold(serverId: string, nick: string): string;
}

const MAX_HELD = 100;

function newSid(): string {
  return b64(crypto.getRandomValues(new Uint8Array(9)));
}

function compare(a: Bytes, b: Bytes): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

export class SecureDms {
  private sessions = new Map<string, Sess>();
  /** The last error a job threw, for tests. */
  lastError: unknown;

  constructor(private readonly host: SecureHost) {}

  private k(serverId: string, peer: string): string {
    return `${serverId}\n${this.host.fold(serverId, peer)}`;
  }

  private get(serverId: string, peer: string): Sess | undefined {
    return this.sessions.get(this.k(serverId, peer));
  }

  /** Runs `job` after the earlier jobs of this chat, so lines go and come in order. */
  private run(s: Sess, job: () => Promise<void>): void {
    s.queue = s.queue.then(job).catch((e: unknown) => {
      this.lastError = e;
    });
  }

  /** True when the DM with `peer` has a session: plain text must not go there. */
  has(serverId: string, peer: string): boolean {
    return this.get(serverId, peer) !== undefined;
  }

  /** For tests and the status: the state, or undefined. */
  state(serverId: string, peer: string): State | undefined {
    return this.get(serverId, peer)?.state;
  }

  /** /secure, /secure ok, /secure off, typed in the DM with `peer`. */
  command(serverId: string, peer: string, arg: string): void {
    const key = this.k(serverId, peer);
    const s = this.sessions.get(key);
    const note = (t: string, kind?: "system" | "error") => this.host.note(serverId, peer, t, kind);
    if (arg === "off") {
      if (!s) return note("This chat is not encrypted.");
      this.sessions.delete(key);
      if (s.state !== "closed") this.host.sendRaw(serverId, peer, formatWire({ op: "end", sid: s.sid }));
      return note("Encryption is off. Lines you type here now go in plain text.");
    }
    if (arg === "ok") {
      if (!s || s.state !== "verify") return note("There is no code to confirm. Type /secure to start.", "error");
      s.state = "secure";
      note(`Encrypted. You confirmed the code ${s.keys!.code} with ${peer}.`);
      for (const h of s.held.splice(0)) this.host.showChat(serverId, peer, h.kind, h.text, false);
      return;
    }
    if (arg !== "") return note("Usage: /secure, /secure ok, /secure off", "error");
    if (s?.state === "offered") return this.accept(serverId, peer, s);
    if (s && s.state !== "closed") return note(this.describe(peer, s));
    this.start(serverId, peer);
  }

  private describe(peer: string, s: Sess): string {
    switch (s.state) {
      case "sent-commit":
        return `Waiting for ${peer} to accept. They type /secure in this chat.`;
      case "sent-key":
        return `Waiting for ${peer}'s honk to answer.`;
      case "verify":
        return `Compare this code with ${peer} by voice or another app, not in this chat: ${s.keys!.code}. If it matches, type /secure ok. If not, type /secure off.`;
      case "secure":
        return `Encrypted, code ${s.keys!.code}.`;
      default:
        return s.state;
    }
  }

  private start(serverId: string, peer: string): void {
    const s: Sess = { role: "a", sid: newSid(), state: "sent-commit", sendCtr: 0n, recvCtr: -1n, held: [], queue: Promise.resolve() };
    this.sessions.set(this.k(serverId, peer), s);
    this.run(s, async () => {
      s.kp = await newKeyPair();
      s.ownCommit = await commitTo(s.kp.pub);
      this.host.sendRaw(serverId, peer, formatWire({ op: "commit", sid: s.sid, data: s.ownCommit }));
      this.host.note(serverId, peer, `Asked ${peer} for an encrypted chat. They accept with /secure.`);
    });
  }

  private accept(serverId: string, peer: string, s: Sess): void {
    s.state = "sent-key";
    this.run(s, async () => {
      s.kp = await newKeyPair();
      this.host.sendRaw(serverId, peer, formatWire({ op: "key", sid: s.sid, data: s.kp.pub }));
      this.host.note(serverId, peer, `Accepted. Waiting for ${peer}'s honk.`);
    });
  }

  private toVerify(serverId: string, peer: string, s: Sess): void {
    s.state = "verify";
    this.host.note(serverId, peer, this.describe(peer, s));
  }

  private abort(serverId: string, peer: string, s: Sess, why: string): void {
    this.sessions.delete(this.k(serverId, peer));
    this.host.note(serverId, peer, `Encryption failed: ${why} Nothing was sent. Type /secure to try again.`, "error");
    // Keep plain text out until the user decides, as for a closed chat.
    this.sessions.set(this.k(serverId, peer), { ...s, state: "closed", keys: undefined, kp: undefined, held: [] });
  }

  /**
   * A PRIVMSG from `from` with the protocol's prefix. `self` is true for your own echo, or
   * a line another client of your account sent: those are dropped quietly.
   */
  incoming(serverId: string, from: string, text: string, self: boolean): void {
    if (self) return;
    const w = parseWire(text);
    if (!w) return; // Not a line honk understands: dropped, never shown as text.
    const key = this.k(serverId, from);
    const s = this.sessions.get(key);
    const note = (t: string, kind?: "system" | "error") => this.host.note(serverId, from, t, kind);

    if (w.op === "commit") {
      if (s?.state === "sent-commit" && s.ownCommit) {
        // Both asked at once: the smaller commit stays "a".
        if (compare(s.ownCommit, w.data) < 0) return;
        const b: Sess = { role: "b", sid: w.sid, state: "offered", peerCommit: w.data, sendCtr: 0n, recvCtr: -1n, held: [], queue: s.queue };
        this.sessions.set(key, b);
        return this.accept(serverId, from, b);
      }
      if (s && s.state !== "offered" && s.state !== "closed") {
        note(`${from} asked for a new encrypted chat, so the old one ended. Type /secure to accept.`);
      } else {
        note(`${from} asks for an encrypted chat. Type /secure to accept, or ignore this.`);
      }
      this.sessions.set(key, { role: "b", sid: w.sid, state: "offered", peerCommit: w.data, sendCtr: 0n, recvCtr: -1n, held: [], queue: s?.queue ?? Promise.resolve() });
      return;
    }
    if (!s || s.sid !== w.sid) {
      if (w.op === "m" && s?.unknownSidNoted !== w.sid) {
        // The peer thinks this chat is encrypted (this honk restarted, say): plain text
        // must not go out by surprise, so the DM closes until the user decides.
        const closed: Sess = s ?? { role: "a", sid: w.sid, state: "closed", sendCtr: 0n, recvCtr: -1n, held: [], queue: Promise.resolve() };
        closed.unknownSidNoted = w.sid;
        if (!s) this.sessions.set(key, closed);
        note(`${from} sent an encrypted line from a chat this honk does not have. Nothing you type here is sent until you type /secure (start again) or /secure off (plain text).`, "error");
      }
      return;
    }
    switch (w.op) {
      case "key":
        if (s.role !== "a" || s.state !== "sent-commit") return;
        this.run(s, async () => {
          if (s.state !== "sent-commit" || !s.kp) return;
          s.state = "sent-key"; // one key only
          try {
            s.keys = await deriveKeys(s.sid, s.kp.priv, s.kp.pub, w.data, w.data);
          } catch {
            return this.abort(serverId, from, s, `${from}'s key is not valid.`);
          }
          this.host.sendRaw(serverId, from, formatWire({ op: "open", sid: s.sid, data: s.kp.pub }));
          this.toVerify(serverId, from, s);
        });
        return;
      case "open":
        if (s.role !== "b" || s.state !== "sent-key") return;
        this.run(s, async () => {
          if (s.state !== "sent-key" || !s.kp || !s.peerCommit) return;
          s.state = "verify";
          if (!equal(await commitTo(w.data), s.peerCommit)) {
            return this.abort(serverId, from, s, `${from}'s key does not match what it promised. Someone may be in the middle.`);
          }
          try {
            s.keys = await deriveKeys(s.sid, s.kp.priv, w.data, s.kp.pub, w.data);
          } catch {
            return this.abort(serverId, from, s, `${from}'s key is not valid.`);
          }
          this.toVerify(serverId, from, s);
        });
        return;
      case "m":
        this.run(s, async () => {
          if (!s.keys || (s.state !== "verify" && s.state !== "secure")) return;
          const dir = s.role === "a" ? "b2a" : "a2b";
          const got = await open(dir === "a2b" ? s.keys.a2b : s.keys.b2a, s.sid, dir, w.data);
          if (!got || got.counter <= s.recvCtr) {
            return note(`A message from ${from} could not be read: it was changed, repeated, or out of order. It is not shown.`, "error");
          }
          s.recvCtr = got.counter;
          if (s.state === "verify") {
            if (s.held.length < MAX_HELD) s.held.push(got);
            else note(`${from} sent more than ${MAX_HELD} lines before you confirmed the code. The rest are dropped.`, "error");
            return;
          }
          this.host.showChat(serverId, from, got.kind, got.text, false);
        });
        return;
      case "end":
        s.state = "closed";
        s.keys = undefined;
        s.kp = undefined;
        s.held = [];
        note(`${from} ended the encrypted chat. Nothing you type here is sent until you type /secure (start again) or /secure off (plain text).`);
        return;
    }
  }

  /**
   * Text you typed in the DM with `peer`. Sends it encrypted when the chat is secure;
   * otherwise says why and sends nothing. Never plain text.
   */
  send(serverId: string, peer: string, kind: PlainKind | "notice", text: string): boolean {
    const s = this.get(serverId, peer);
    if (!s) return false;
    if (s.state !== "secure" || !s.keys) {
      this.host.note(serverId, peer, `Not sent. ${s.state === "closed" ? `${peer} ended the encrypted chat. Type /secure or /secure off.` : this.describe(peer, s)}`, "error");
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
        this.host.sendRaw(serverId, peer, formatWire({ op: "m", sid: s.sid, data }));
      });
    }
    return true;
  }

  /** The peer's plain-text line in a DM that has a session: it gets a mark the peer can't fake. */
  markPlain(serverId: string, peer: string, text: string): string {
    return this.has(serverId, peer) ? `[NOT ENCRYPTED] ${text}` : text;
  }
}

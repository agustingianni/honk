/**
 * PROTOTYPE, throwaway (branch prototype/e2e-dm). "Verify with GitHub" for encrypted DMs.
 * Each honk has a honk key (honkKey.prototype.ts). `/secure github` signs it once with an
 * SSH key that GitHub lists for you: the vouch. A peer that does not know your honk key
 * asks for the vouch and checks it against GitHub. No chat is ever signed, so a chat
 * stays deniable. See docs/research/encrypted-dms.md.
 *
 * The vouch is an sshsig (namespace "honk-e2e", made by `ssh-keygen -Y sign`) of
 *
 *   "honk-e2e v1 vouch\0" | honk key (32) | host | 0 | numeric GitHub user id
 *
 * Checked here with WebCrypto only: ssh-ed25519, ssh-rsa (rsa-sha2-256/512), and
 * ecdsa-sha2-nistp256/384/521. sk- keys (FIDO, such as a YubiKey) are not supported yet.
 */

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

type Bytes = Uint8Array<ArrayBuffer>;
const enc = new TextEncoder();

export const NAMESPACE = "honk-e2e";
/** GitHub's rule for user names: letters, digits and single dashes, at most 39. */
export const GITHUB_NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

function concat(...parts: Bytes[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** What the vouch signs: "honk key K belongs to user `id` on `host`". */
export function vouchMessage(honkKey: Bytes, host: string, id: number): Bytes {
  return concat(enc.encode("honk-e2e v1 vouch\0"), honkKey, enc.encode(`${host}\0${id}`));
}

// ---------------------------------------------------------------- SSH wire format

class Reader {
  at = 0;
  constructor(readonly b: Bytes) {}
  u32(): number {
    if (this.at + 4 > this.b.length) throw new Error("short");
    const n = new DataView(this.b.buffer, this.b.byteOffset).getUint32(this.at);
    this.at += 4;
    return n;
  }
  bytes(n: number): Bytes {
    if (this.at + n > this.b.length) throw new Error("short");
    const out = this.b.slice(this.at, this.at + n);
    this.at += n;
    return out;
  }
  str(): Bytes {
    return this.bytes(this.u32());
  }
  text(): string {
    return new TextDecoder().decode(this.str());
  }
  done(): boolean {
    return this.at === this.b.length;
  }
}

function sshString(b: Bytes): Bytes {
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, b.length);
  return concat(len, b);
}

/** An mpint without its sign byte, left-padded to `len` bytes when given. */
function unsigned(b: Bytes, len?: number): Bytes {
  let i = 0;
  while (i < b.length - 1 && b[i] === 0) i++;
  const out = b.slice(i);
  if (len === undefined || out.length === len) return out;
  if (out.length > len) throw new Error("number too long");
  return concat(new Uint8Array(len - out.length), out);
}

function b64url(b: Bytes): string {
  return Buffer.from(b).toString("base64url");
}

/** "ssh-ed25519 AAAA..." (comment dropped) -> its type and wire bytes. */
export function parseAuthorizedKey(line: string): { type: string; blob: Bytes } | undefined {
  const m = /^(\S+)\s+([A-Za-z0-9+/=]+)/.exec(line.trim());
  if (!m) return undefined;
  const blob = new Uint8Array(Buffer.from(m[2]!, "base64"));
  try {
    if (new Reader(blob).text() !== m[1]) return undefined;
  } catch {
    return undefined;
  }
  return { type: m[1]!, blob };
}

/** The same key in the form "ssh-ed25519 AAAA...", for display and storage. */
export function keyLine(blob: Bytes): string {
  return `${new Reader(blob).text()} ${Buffer.from(blob).toString("base64")}`;
}

const CURVES: Record<string, { named: string; hash: string; size: number }> = {
  nistp256: { named: "P-256", hash: "SHA-256", size: 32 },
  nistp384: { named: "P-384", hash: "SHA-384", size: 48 },
  nistp521: { named: "P-521", hash: "SHA-512", size: 66 },
};

const P25519 = 2n ** 255n - 19n;
/** The y of an order-8 point; p - Y8 is the other one. */
const Y8 = 0x7a03ac9277fdc74ec6cc392cfa53202a0f67100d760b3cba4fd84d3d706a17c7n;

/**
 * True for an Ed25519 key that is a small-order point (y is 1, p - 1, 0, Y8 or p - Y8) or
 * not spelled canonically (y >= p). For those keys Bun 1.4.5 accepts a forged signature
 * (R = the identity point, S = 0) over many messages.
 */
export function weakEd25519(key: Uint8Array): boolean {
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? key[i]! & 0x7f : key[i]!);
  if (y >= P25519) return true;
  return y === 0n || y === 1n || y === P25519 - 1n || y === Y8 || y === P25519 - Y8;
}

/** True when `sig` (an SSH signature blob: format, bytes) is `key`'s signature of `data`. */
async function verifyRaw(keyBlob: Bytes, sigBlob: Bytes, data: Bytes): Promise<boolean> {
  const k = new Reader(keyBlob);
  const type = k.text();
  const s = new Reader(sigBlob);
  const format = s.text();
  const sig = s.str();
  if (type === "ssh-ed25519") {
    if (format !== "ssh-ed25519") return false;
    const raw = k.str();
    // Bun's Ed25519 accepts forged signatures for small-order keys, so those are refused here.
    if (raw.length !== 32 || weakEd25519(raw)) return false;
    const pub = await crypto.subtle.importKey("raw", raw, { name: "Ed25519" }, false, ["verify"]);
    return crypto.subtle.verify({ name: "Ed25519" }, pub, sig, data);
  }
  if (type === "ssh-rsa") {
    // sshsig never uses SHA-1 ("ssh-rsa" signatures).
    const hash = format === "rsa-sha2-512" ? "SHA-512" : format === "rsa-sha2-256" ? "SHA-256" : undefined;
    if (!hash) return false;
    const e = unsigned(k.str());
    const n = unsigned(k.str());
    if (n.length === 0 || (n.length - 1) * 8 + (32 - Math.clz32(n[0]!)) < 2048) return false;
    const pub = await crypto.subtle.importKey("jwk", { kty: "RSA", e: b64url(e), n: b64url(n) }, { name: "RSASSA-PKCS1-v1_5", hash }, false, ["verify"]);
    return crypto.subtle.verify({ name: "RSASSA-PKCS1-v1_5" }, pub, sig, data);
  }
  const ec = /^ecdsa-sha2-(nistp256|nistp384|nistp521)$/.exec(type);
  if (ec) {
    const curve = CURVES[ec[1]!]!;
    if (format !== type || k.text() !== ec[1]) return false;
    const pub = await crypto.subtle.importKey("raw", k.str(), { name: "ECDSA", namedCurve: curve.named }, false, ["verify"]);
    const rs = new Reader(sig);
    const raw = concat(unsigned(rs.str(), curve.size), unsigned(rs.str(), curve.size));
    return crypto.subtle.verify({ name: "ECDSA", hash: curve.hash }, pub, raw, data);
  }
  return false; // sk-ssh-ed25519@openssh.com and others: not supported yet.
}

/** The sshsig blob inside ssh-keygen's armored output. */
export function unarmor(armored: string): Bytes {
  const body = armored.replace(/-----(BEGIN|END) SSH SIGNATURE-----/g, "").replace(/\s+/g, "");
  return new Uint8Array(Buffer.from(body, "base64"));
}

/**
 * Checks an sshsig over `message` in namespace "honk-e2e". Returns the signer's key (wire
 * bytes) when the signature is good, else undefined. It does not say whether the key is
 * one you trust: the caller compares it with GitHub's list.
 */
export async function verifySshsig(sigBlob: Bytes, message: Bytes): Promise<Bytes | undefined> {
  try {
    const r = new Reader(sigBlob);
    if (new TextDecoder().decode(r.bytes(6)) !== "SSHSIG" || r.u32() !== 1) return undefined;
    const pub = r.str();
    const ns = r.str();
    const reserved = r.str();
    const hashAlg = r.text();
    const sig = r.str();
    if (!r.done() || new TextDecoder().decode(ns) !== NAMESPACE) return undefined;
    const h = hashAlg === "sha512" ? "SHA-512" : hashAlg === "sha256" ? "SHA-256" : undefined;
    if (!h) return undefined;
    const digest = new Uint8Array(await crypto.subtle.digest(h, message));
    const data = concat(enc.encode("SSHSIG"), sshString(ns), sshString(reserved), sshString(enc.encode(hashAlg)), sshString(digest));
    return (await verifyRaw(pub, sig, data)) ? pub : undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------- signing

/** "~/x" -> the home folder's x. */
function expand(path: string): string {
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

/**
 * Signs `message` with `ssh-keygen -Y sign`, the way git signs commits. `keyPath` names a
 * public key whose private half is in ssh-agent (or on a hardware key), so honk never
 * reads a private key. Fails after `timeoutMs` (a hardware key waiting for a touch, or
 * a passphrase prompt nobody can answer).
 */
export function sshSign(keyPath: string, message: Bytes, timeoutMs = 30_000): Promise<Bytes> {
  return new Promise((resolve, reject) => {
    // stdin is the message; no terminal, so ssh-keygen cannot stop to ask for a passphrase.
    const child = spawn("ssh-keygen", ["-Y", "sign", "-f", expand(keyPath), "-n", NAMESPACE], {
      stdio: ["pipe", "pipe", "pipe"],
      detached: true,
      env: { ...process.env, SSH_ASKPASS_REQUIRE: "never", DISPLAY: "" },
    });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`ssh-keygen did not finish in ${timeoutMs / 1000} s`));
    }, timeoutMs);
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (err += d.toString()));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0 && out.includes("BEGIN SSH SIGNATURE")) resolve(unarmor(out));
      else reject(new Error(err.trim().split("\n").pop() || `ssh-keygen exited with ${code}`));
    });
    child.stdin.end(Buffer.from(message));
  });
}

// ---------------------------------------------------------------- GitHub

/**
 * Where GitHub is. HONK_E2E_GITHUB_API and HONK_E2E_GITHUB_WEB point at a fake GitHub for
 * tests, but only when honk runs from source: a built honk (files under /$bunfs/) never
 * lets an environment variable change where keys come from.
 */
export function githubUrls(env = process.env): { api: string; web: string } {
  const fromSource = !Bun.main.startsWith("/$bunfs/") && !/^[A-Z]:\\~BUN\\/.test(Bun.main);
  return {
    api: (fromSource && env.HONK_E2E_GITHUB_API) || "https://api.github.com",
    web: (fromSource && env.HONK_E2E_GITHUB_WEB) || "https://github.com",
  };
}

async function get(url: string, accept: string, who: string, timeoutMs: number): Promise<Response> {
  const res = await fetch(url, {
    headers: { accept, "user-agent": "honk", "x-github-api-version": "2022-11-28" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status === 404) throw new Error(`GitHub has no user ${who}`);
  if (res.status === 403 || res.status === 429) throw new Error("GitHub's rate limit was reached");
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  return res;
}

/** The user `name`'s numeric id and the name as GitHub spells it. */
export async function githubUserByName(name: string, urls = githubUrls(), timeoutMs = 10_000): Promise<{ id: number; login: string }> {
  if (!GITHUB_NAME_RE.test(name)) throw new Error(`"${name}" is not a GitHub user name`);
  const j = (await (await get(`${urls.api}/users/${name}`, "application/vnd.github+json", name, timeoutMs)).json()) as { id?: unknown; login?: unknown };
  if (typeof j.id !== "number" || typeof j.login !== "string") throw new Error("GitHub's answer was not a user");
  return { id: j.id, login: j.login };
}

/** The user with numeric id `id`, by its name today: a rename does not change the id. */
export async function githubUserById(id: number, urls = githubUrls(), timeoutMs = 10_000): Promise<{ id: number; login: string }> {
  const j = (await (await get(`${urls.api}/user/${id}`, "application/vnd.github+json", `#${id}`, timeoutMs)).json()) as { id?: unknown; login?: unknown };
  if (j.id !== id || typeof j.login !== "string" || !GITHUB_NAME_RE.test(j.login)) throw new Error("GitHub's answer was not that user");
  return { id, login: j.login };
}

function holds(lines: string[], blob: Bytes): boolean {
  const want = Buffer.from(blob).toString("base64");
  return lines.some((l) => {
    const k = parseAuthorizedKey(l);
    return k !== undefined && Buffer.from(k.blob).toString("base64") === want;
  });
}

/**
 * Whether GitHub lists `blob` for `login`: as a signing key (asked first), as a login key
 * (USER.keys, asked only when needed), or not at all. Throws a short reason when GitHub
 * cannot answer.
 */
export async function githubListsKey(login: string, blob: Bytes, urls = githubUrls(), timeoutMs = 10_000): Promise<"signing" | "login" | undefined> {
  let signingError: unknown;
  try {
    const res = await get(`${urls.api}/users/${login}/ssh_signing_keys?per_page=100`, "application/vnd.github+json", login, timeoutMs);
    const j = (await res.json()) as unknown;
    const lines = Array.isArray(j) ? j.flatMap((k) => (k && typeof k === "object" && typeof (k as { key?: unknown }).key === "string" ? [(k as { key: string }).key] : [])) : [];
    if (holds(lines, blob)) return "signing";
  } catch (e) {
    signingError = e;
  }
  try {
    const lines = (await (await get(`${urls.web}/${login}.keys`, "text/plain", login, timeoutMs)).text()).split("\n");
    if (holds(lines, blob)) return "login";
  } catch (e) {
    throw signingError ?? e;
  }
  return undefined;
}

/** OpenSSH 8.1 added `ssh-keygen -Y sign`. Throws a short reason when ssh is older or missing. */
export function checkOpenSsh(): void {
  const r = Bun.spawnSync(["ssh", "-V"]);
  const v = /OpenSSH_(\d+)\.(\d+)/.exec(r.stderr.toString() + r.stdout.toString());
  if (!v) throw new Error("honk could not find OpenSSH (ssh -V)");
  const [major, minor] = [Number(v[1]), Number(v[2])];
  if (major < 8 || (major === 8 && minor < 1)) throw new Error(`OpenSSH ${major}.${minor} is too old: signing needs 8.1 or newer`);
}

// ---------------------------------------------------------------- the vouch

/** vouch.json: your honk key's vouch, made once by /secure github. */
export interface Vouch {
  host: string;
  id: number;
  /** The name when it was made, for messages only: the id is what counts. */
  login: string;
  /** base64url of the sshsig. */
  sig: string;
}

/** The vouch on the wire: host, id and the sshsig, without the login (a peer looks it up). */
export function packVouch(v: Vouch): string {
  return Buffer.from(concat(enc.encode(`${v.host}\0${v.id}\0`), new Uint8Array(Buffer.from(v.sig, "base64url")))).toString("base64url");
}

export function unpackVouch(b64: string): { host: string; id: number; sig: Bytes } | undefined {
  const b = new Uint8Array(Buffer.from(b64, "base64url"));
  const z1 = b.indexOf(0);
  const z2 = z1 < 0 ? -1 : b.indexOf(0, z1 + 1);
  if (z2 < 0) return undefined;
  const host = new TextDecoder().decode(b.slice(0, z1));
  const idText = new TextDecoder().decode(b.slice(z1 + 1, z2));
  if (!/^[1-9]\d{0,15}$/.test(idText)) return undefined;
  return { host, id: Number(idText), sig: b.slice(z2 + 1) };
}

// ---------------------------------------------------------------- trust

/** One honk key you trust, and whose it is. */
export interface TrustedKey {
  /** "github.com:12345" (vouched), or "code:<serverId>:<nick>" (only a code was compared). */
  person: string;
  /** The GitHub name when trusted, or the nick: for messages. */
  name: string;
  /** YYYY-MM-DD. */
  since: string;
  how: "github" | "code";
}

export interface TrustFile {
  /** base64url honk key -> whose it is. */
  keys: Record<string, TrustedKey>;
  /** "<serverId> <folded nick>" -> the person last verified behind that nick. */
  seen: Record<string, string>;
}

export interface TrustStore {
  read(): TrustFile;
  write(file: TrustFile): void;
}

export function memoryTrust(): TrustStore {
  let file: TrustFile = { keys: {}, seen: {} };
  return { read: () => structuredClone(file), write: (f) => (file = structuredClone(f)) };
}

/** trusted-keys.json, mode 0600 like secure-dms.json. */
export function fileTrust(path: string, onError: (msg: string) => void): TrustStore {
  return {
    read() {
      try {
        const f = JSON.parse(readFileSync(path, "utf8")) as TrustFile;
        return { keys: f.keys ?? {}, seen: f.seen ?? {} };
      } catch {
        return { keys: {}, seen: {} };
      }
    },
    write(file) {
      try {
        writeFileSync(path, JSON.stringify(file, null, 2), { mode: 0o600 });
      } catch (e) {
        onError(`could not save ${path}: ${(e as Error).message}`);
      }
    },
  };
}

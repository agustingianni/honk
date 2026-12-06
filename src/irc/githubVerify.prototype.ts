/**
 * PROTOTYPE, throwaway (branch prototype/e2e-dm). "Verify with GitHub" for encrypted DMs:
 * each side signs the chat's transcript with an SSH key that GitHub lists for its user,
 * so nobody has to read a code. See docs/research/encrypted-dms.md.
 *
 * What is signed (an sshsig, namespace "honk-e2e", made by `ssh-keygen -Y sign`):
 *
 *   "honk-e2e v1 github\0" | t | role ("a" or "b") | 0 | my GitHub name | 0 | peer's GitHub name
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

/** The bytes each side signs. `role` is the signer's. */
export function signedMessage(t: Bytes, role: "a" | "b", signer: string, peer: string): Bytes {
  return concat(enc.encode("honk-e2e v1 github\0"), t, enc.encode(`${role}\0${signer.toLowerCase()}\0${peer.toLowerCase()}`));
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

/** True when `sig` (an SSH signature blob: format, bytes) is `key`'s signature of `data`. */
async function verifyRaw(keyBlob: Bytes, sigBlob: Bytes, data: Bytes): Promise<boolean> {
  const k = new Reader(keyBlob);
  const type = k.text();
  const s = new Reader(sigBlob);
  const format = s.text();
  const sig = s.str();
  if (type === "ssh-ed25519") {
    if (format !== "ssh-ed25519") return false;
    const pub = await crypto.subtle.importKey("raw", k.str(), { name: "Ed25519" }, false, ["verify"]);
    return crypto.subtle.verify({ name: "Ed25519" }, pub, sig, data);
  }
  if (type === "ssh-rsa") {
    // sshsig never uses SHA-1 ("ssh-rsa" signatures).
    const hash = format === "rsa-sha2-512" ? "SHA-512" : format === "rsa-sha2-256" ? "SHA-256" : undefined;
    if (!hash) return false;
    const e = unsigned(k.str());
    const n = unsigned(k.str());
    if (n.length * 8 < 2048) return false;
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

export interface GithubKeys {
  /** "ssh-ed25519 AAAA..." lines from /users/NAME/ssh_signing_keys. */
  signing: string[];
  /** The same, from github.com/NAME.keys. */
  login: string[];
}

/** For tests and the fake GitHub: HONK_E2E_GITHUB_API and HONK_E2E_GITHUB_WEB. */
export function githubUrls(env = process.env): { api: string; web: string } {
  return { api: env.HONK_E2E_GITHUB_API ?? "https://api.github.com", web: env.HONK_E2E_GITHUB_WEB ?? "https://github.com" };
}

/** Both of `name`'s key lists. Throws a short reason when either cannot be read. */
export async function fetchGithubKeys(name: string, urls = githubUrls(), timeoutMs = 10_000): Promise<GithubKeys> {
  if (!GITHUB_NAME_RE.test(name)) throw new Error(`"${name}" is not a GitHub user name`);
  const get = async (url: string, accept: string) => {
    const res = await fetch(url, { headers: { accept, "user-agent": "honk" }, signal: AbortSignal.timeout(timeoutMs) });
    if (res.status === 404) throw new Error(`GitHub has no user ${name}`);
    if (res.status === 403 || res.status === 429) throw new Error("GitHub's rate limit was reached");
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    return res;
  };
  const [signingRes, loginRes] = await Promise.all([
    get(`${urls.api}/users/${name}/ssh_signing_keys`, "application/vnd.github+json"),
    get(`${urls.web}/${name}.keys`, "text/plain"),
  ]);
  const signingJson = (await signingRes.json()) as unknown;
  const signing = Array.isArray(signingJson)
    ? signingJson.flatMap((k) => (k && typeof k === "object" && typeof (k as { key?: unknown }).key === "string" ? [(k as { key: string }).key] : []))
    : [];
  const login = (await loginRes.text()).split("\n").map((l) => l.trim()).filter(Boolean);
  return { signing, login };
}

/** Which of `keys` holds `blob`, signing keys first. */
export function findKey(keys: GithubKeys, blob: Bytes): "signing" | "login" | undefined {
  const want = Buffer.from(blob).toString("base64");
  const has = (list: string[]) => list.some((l) => parseAuthorizedKey(l) && Buffer.from(parseAuthorizedKey(l)!.blob).toString("base64") === want);
  return has(keys.signing) ? "signing" : has(keys.login) ? "login" : undefined;
}

// ---------------------------------------------------------------- trust

export interface TrustFile {
  /** "github:bob-gh" -> the keys you trusted for that name, as "ssh-ed25519 AAAA..." lines. */
  names: Record<string, { keys: string[] }>;
  /** "<serverId> <folded nick>" -> the GitHub name last verified for that nick. */
  seen: Record<string, string>;
}

export interface TrustStore {
  read(): TrustFile;
  write(file: TrustFile): void;
}

export function memoryTrust(): TrustStore {
  let file: TrustFile = { names: {}, seen: {} };
  return { read: () => structuredClone(file), write: (f) => (file = structuredClone(f)) };
}

/** trusted-github.json, mode 0600 like secure-dms.json. */
export function fileTrust(path: string, onError: (msg: string) => void): TrustStore {
  return {
    read() {
      try {
        const f = JSON.parse(readFileSync(path, "utf8")) as TrustFile;
        return { names: f.names ?? {}, seen: f.seen ?? {} };
      } catch {
        return { names: {}, seen: {} };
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

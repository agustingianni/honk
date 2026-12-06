/**
 * PROTOTYPE, throwaway (branch prototype/e2e-dm). The honk key: one long-lived X25519 key
 * per honk install, kept in identity.key (mode 0600). It never signs anything. A chat
 * proves it with two extra Diffie-Hellman results, as Signal's X3DH does, so a chat
 * stays deniable:
 *
 *   chat keys = HKDF( DH(A, B) | DH(A, K_b) | DH(K_a, B) ,  fixed salt,  info = label | t2 )
 *   t2        = SHA-256( "honk-e2e v1 transcript2" | t | K_a | K_b )
 *
 * A and B are the chat's one-time keys, K_a and K_b the honk keys of the side that sent
 * the commit ("a") and the other side ("b"). Each side then sends a confirm line:
 *
 *   HMAC( confirm key, "honk-e2e v1 confirm" | role | my nick | peer nick )
 *
 * Both nicks are as that side sees them, so a relay under another nick fails the check.
 */

import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

type Bytes = Uint8Array<ArrayBuffer>;
const enc = new TextEncoder();

/** The HKDF salt of every chat key. Fixed: RFC 5869 wants a salt the attacker does not
 *  choose, and a man in the middle picks part of each transcript. */
export const HKDF_SALT: Bytes = enc.encode("honk-e2e v1 hkdf salt");

export interface HonkKey {
  priv: CryptoKey;
  pub: Bytes;
}

function concat(...parts: Bytes[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export function b64(b: Bytes): string {
  return Buffer.from(b).toString("base64url");
}

async function importPriv(jwk: JsonWebKey): Promise<CryptoKey> {
  return crypto.subtle.importKey("jwk", { ...jwk, key_ops: ["deriveBits"] }, { name: "X25519" }, false, ["deriveBits"]);
}

/** A new honk key that only lives in memory (tests, and honk --demo). */
export async function memoryHonkKey(): Promise<HonkKey> {
  const kp = (await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", kp.privateKey);
  return { priv: await importPriv(jwk), pub: new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey)) };
}

/**
 * The honk key in `path`, made and saved (mode 0600) the first time. Only a missing file
 * makes a new key. Any other problem throws, so a file honk cannot read (wrong owner, a
 * damaged file) never silently becomes a new identity.
 */
export async function loadHonkKey(path: string): Promise<HonkKey> {
  const text = readKeyFile(path);
  if (text !== undefined) return parseKey(path, text);
  const kp = (await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", kp.privateKey);
  // At first start the state folder may not exist yet.
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // Written whole to a temporary file, then linked in place: link fails when the file
  // exists, so a second honk starting at the same moment keeps the first one's key.
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ kty: jwk.kty, crv: jwk.crv, d: jwk.d, x: jwk.x }), { mode: 0o600 });
  try {
    linkSync(tmp, path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    return parseKey(path, readFileSync(path, "utf8"));
  } finally {
    unlinkSync(tmp);
  }
  return { priv: await importPriv(jwk), pub: new Uint8Array(Buffer.from(jwk.x!, "base64url")) };
}

function readKeyFile(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`${path} could not be read (${(e as Error).message}). honk did not replace it.`);
  }
}

async function parseKey(path: string, text: string): Promise<HonkKey> {
  try {
    const jwk = JSON.parse(text) as JsonWebKey;
    if (jwk.kty === "OKP" && jwk.crv === "X25519" && jwk.d && jwk.x) {
      return { priv: await importPriv(jwk), pub: new Uint8Array(Buffer.from(jwk.x, "base64url")) };
    }
  } catch {
    // Reported below.
  }
  throw new Error(`${path} is not a honk key. honk did not replace it. Move it away to make a new one.`);
}

async function dh(priv: CryptoKey, pub: Bytes): Promise<Bytes> {
  const key = await crypto.subtle.importKey("raw", pub, { name: "X25519" }, false, []);
  const s = new Uint8Array(await crypto.subtle.deriveBits({ name: "X25519", public: key }, priv, 256));
  if (s.every((x) => x === 0)) throw new Error("bad peer key");
  return s;
}

export interface Stage2 {
  a2b: CryptoKey;
  b2a: CryptoKey;
  confirm: CryptoKey;
  t2: Bytes;
}

/**
 * The chat keys once both honk keys are known. `eph` is this side's one-time private key,
 * `peerEph` the other side's one-time public key.
 */
export async function deriveStage2(
  role: "a" | "b",
  t: Bytes,
  eph: CryptoKey,
  peerEph: Bytes,
  me: HonkKey,
  peerKey: Bytes,
): Promise<Stage2> {
  const s = await dh(eph, peerEph);
  // dh1 = DH(A, K_b), dh2 = DH(K_a, B), whichever side computes them.
  const dh1 = role === "a" ? await dh(eph, peerKey) : await dh(me.priv, peerEph);
  const dh2 = role === "a" ? await dh(me.priv, peerEph) : await dh(eph, peerKey);
  const [ka, kb] = role === "a" ? [me.pub, peerKey] : [peerKey, me.pub];
  const t2 = new Uint8Array(await crypto.subtle.digest("SHA-256", concat(enc.encode("honk-e2e v1 transcript2\0"), t, ka, kb)));
  const ikm = await crypto.subtle.importKey("raw", concat(s, dh1, dh2), "HKDF", false, ["deriveBits"]);
  const bits = async (label: string) =>
    new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: HKDF_SALT, info: concat(enc.encode(`${label}\0`), t2) }, ikm, 256));
  const aes = async (info: string) => crypto.subtle.importKey("raw", await bits(info), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  const confirm = await crypto.subtle.importKey("raw", await bits("honk-e2e v1 stage2 confirm"), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  return { a2b: await aes("honk-e2e v1 stage2 a2b"), b2a: await aes("honk-e2e v1 stage2 b2a"), confirm, t2 };
}

function confirmData(role: "a" | "b", signerNick: string, receiverNick: string): Bytes {
  return enc.encode(`honk-e2e v1 confirm\0${role}\0${signerNick}\0${receiverNick}`);
}

/** This side's confirm line: `myNick` and `peerNick` folded, as this side sees them. */
export async function makeConfirm(k: Stage2, role: "a" | "b", myNick: string, peerNick: string): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.sign("HMAC", k.confirm, confirmData(role, myNick, peerNick)));
}

/** Checks the peer's confirm line: it should name `peerNick` as itself and `myNick` as its peer. */
export function checkConfirm(k: Stage2, peerRole: "a" | "b", mac: Bytes, peerNick: string, myNick: string): Promise<boolean> {
  return crypto.subtle.verify("HMAC", k.confirm, mac, confirmData(peerRole, peerNick, myNick));
}

/**
 * SASL mechanisms behind one small interface. honk's config names the method
 * (`authMethod`): "sasl" is SCRAM-SHA-512 or SCRAM-SHA-256 when the server offers
 * one, else PLAIN; "scram" is SCRAM only; "saslExternal" is EXTERNAL with the TLS
 * client certificate.
 */

import { createHash, createHmac, pbkdf2, randomBytes, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { parseKv } from "./isupport.ts";
import { saslprep } from "./saslprep.ts";

/** The values of a server's "authMethod" config key. */
export const AUTH_METHODS = ["sasl", "scram", "saslExternal", "NickServ"] as const;
export type AuthMethod = (typeof AUTH_METHODS)[number];

/**
 * The answer to one server challenge (empty for "AUTHENTICATE +"). undefined is no
 * answer: the server refused (SCRAM's e=: a wrong password, or an account with no SCRAM
 * key), and its 904 comes next.
 */
export type Reply = Uint8Array | undefined;

/**
 * The PBKDF2 work SCRAM needs before it can answer the server's first message: the
 * salted password. A million rounds take about 0.3 s, so the caller makes it with
 * deriveKey, in the thread pool, and hands it to withKey (#660).
 */
export interface KeyRequest {
  readonly password: string;
  readonly salt: Buffer;
  readonly rounds: number;
  readonly hash: "sha256" | "sha512";
  readonly bytes: number;
}

/** A respond() that needs a key first (see KeyRequest). */
export interface NeedsKey {
  readonly needKey: KeyRequest;
}

export const needsKey = (r: Reply | NeedsKey): r is NeedsKey => r !== undefined && "needKey" in r;

const pbkdf2Async = promisify(pbkdf2);

/** Makes the key of a KeyRequest in the thread pool, so other connections and the UI don't wait. */
export function deriveKey(r: KeyRequest): Promise<Buffer> {
  return pbkdf2Async(r.password, r.salt, r.rounds, r.bytes, r.hash);
}

export interface Mechanism {
  readonly name: string;
  /**
   * The Reply to one server challenge, or a KeyRequest to make first. It throws a
   * SaslAbort when the server's message is wrong: honk then sends "AUTHENTICATE *".
   */
  respond(challenge: Uint8Array): Reply | NeedsKey;
  /** The Reply once the key of the last NeedsKey is made. */
  withKey?(salted: Buffer): Reply;
  /**
   * For a mechanism where the server proves it knows the password (SCRAM): true once it
   * did. A 903 before that comes from a server that skipped its proof.
   */
  done?(): boolean;
}

/** Why honk stopped a SASL exchange: a sentence for the user. */
export class SaslAbort extends Error {}

const utf8 = new TextEncoder();

/**
 * RFC 4616: authzid NUL authcid NUL password, in UTF-8 (#159; btoa throws on it). The
 * authzid is empty, as honk sends it today, so the server takes the account itself.
 */
export function plain(account: string, password: string): Mechanism {
  return { name: "PLAIN", respond: () => utf8.encode(`\0${account}\0${password}`) };
}

/** The certificate is on the TLS socket, so the payload is empty. */
export function external(): Mechanism {
  return { name: "EXTERNAL", respond: () => new Uint8Array(0) };
}

/**
 * The AUTHENTICATE lines for one payload: base64 in chunks of 400. An empty payload,
 * or a last chunk of exactly 400, is followed by "AUTHENTICATE +".
 */
export function authenticateLines(payload: Uint8Array): string[] {
  const b64 = Buffer.from(payload).toString("base64");
  const out: string[] = [];
  for (let i = 0; i < b64.length; i += 400) out.push(`AUTHENTICATE ${b64.slice(i, i + 400)}`);
  if (b64.length % 400 === 0) out.push("AUTHENTICATE +");
  return out;
}

/** The most PBKDF2 rounds honk runs at each login: about 0.3 s of one CPU for a million. */
const MAX_ITERATIONS = 1_000_000;
/** RFC 7677: fewer rounds make the proof cheap to guess the password from. */
const MIN_ITERATIONS = 4096;

/** The SCRAM hashes honk speaks: SCRAM-SHA-256 (Ergo) and SCRAM-SHA-512 (Libera's Atheme). */
export type ScramHash = "SHA-256" | "SHA-512";

/**
 * SCRAM-SHA-256 (RFC 5802, RFC 7677) or SCRAM-SHA-512 (draft-melnikov-scram-sha-512),
 * without channel binding. The client sends its
 * nonce, the server answers with its nonce, salt and rounds, the client proves it knows
 * the password, and the server proves it knows it too:
 *
 *   C: n,,n=user,r=rOprNGfwEbeRWgbNEkqO
 *   S: r=rOprNGfwEbeRWgbNEkqO%hvYDp...,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096
 *   C: c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDp...,p=dHzbZapWIk4jUhN+Ute9...
 *   S: v=6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=
 *   C: (empty)
 *
 * An e= from the server gives no answer (see Mechanism). A wrong server proof, or a
 * server message honk can't use, throws a SaslAbort. The server's first message gets a
 * KeyRequest, and withKey gives the client's answer.
 */
export function scram(
  account: string,
  password: string,
  { hash = "SHA-256", nonce = randomBytes(18).toString("base64") }: { hash?: ScramHash; nonce?: string } = {},
): Mechanism {
  const [algorithm, keyBytes] = hash === "SHA-512" ? (["sha512", 64] as const) : (["sha256", 32] as const);
  const clientFirstBare = `n=${escapeName(normalize(account))},r=${nonce}`;
  let step: "first" | "final" | "key" | "proof" | "done" = "first";
  /** From the server's first message, for withKey: the nonce and the text the proofs sign. */
  let pending = { r: "", serverFirst: "" };
  /** The server signature honk expects back in the "proof" step. */
  let verify = Buffer.alloc(0);
  const hmac = (key: Buffer, text: string) => createHmac(algorithm, key).update(text).digest();
  const text = (b: Uint8Array) => Buffer.from(b).toString("utf8");
  return {
    name: `SCRAM-${hash}`,
    done: () => step === "done",
    respond(challenge) {
      if (step === "first") {
        step = "final";
        return utf8.encode(`n,,${clientFirstBare}`);
      }
      const serverText = text(challenge);
      const f = parseKv(serverText);
      if (f.has("e") && step !== "done") return undefined;
      switch (step) {
        case "final": {
          const serverFirst = serverText;
          if (f.has("m")) throw new SaslAbort("The server asked for a SCRAM extension honk does not know.");
          const r = f.get("r");
          const s = f.get("s");
          const i = Number(f.get("i"));
          if (!r || !r.startsWith(nonce) || r.length === nonce.length || !s || !Number.isInteger(i) || i < 1) {
            throw new SaslAbort("The server's SCRAM message is broken.");
          }
          if (i < MIN_ITERATIONS) throw new SaslAbort(`The server asked for only ${i} SCRAM rounds, fewer than the ${MIN_ITERATIONS} RFC 7677 asks for.`);
          if (i > MAX_ITERATIONS) throw new SaslAbort(`The server asked for ${i} SCRAM rounds, more than honk runs (${MAX_ITERATIONS}).`);
          pending = { r, serverFirst };
          step = "key";
          return { needKey: { password: normalize(password), salt: Buffer.from(s, "base64"), rounds: i, hash: algorithm, bytes: keyBytes } };
        }
        case "key":
          throw new Error("a SCRAM challenge before withKey");
        case "proof": {
          const v = Buffer.from(f.get("v") ?? "", "base64");
          if (v.length !== verify.length || !timingSafeEqual(v, verify)) {
            throw new SaslAbort("The server's SCRAM proof is wrong: it does not know your password, so it may not be the real server.");
          }
          step = "done";
          return new Uint8Array(0);
        }
        case "done":
          throw new SaslAbort("The server sent more SCRAM messages after its proof.");
      }
    },
    withKey(salted) {
      if (step !== "key") throw new Error("withKey without a KeyRequest");
      const clientKey = hmac(salted, "Client Key");
      const withoutProof = `c=biws,r=${pending.r}`;
      const authMessage = `${clientFirstBare},${pending.serverFirst},${withoutProof}`;
      const signature = hmac(createHash(algorithm).update(clientKey).digest(), authMessage);
      const proof = Buffer.from(clientKey.map((b, k) => b ^ signature[k]!));
      verify = hmac(hmac(salted, "Server Key"), authMessage);
      step = "proof";
      return utf8.encode(`${withoutProof},p=${proof.toString("base64")}`);
    },
  };
}

/** RFC 5802: "=" and "," in a name are written "=3D" and "=2C". */
function escapeName(name: string): string {
  return name.replaceAll("=", "=3D").replaceAll(",", "=2C");
}

/** RFC 5802 Normalize(): SASLprep, or the string as it is when SASLprep refuses it. */
function normalize(s: string): string {
  return saslprep(s) || s;
}

import { describe, expect, test } from "bun:test";
import { SaslAbort, scram, type Mechanism } from "./sasl.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();
/** The client's answer to `challenge`, as text; undefined for no answer. */
const say = (m: Mechanism, challenge: string) => {
  const reply = m.respond(enc.encode(challenge));
  return reply && dec.decode(reply);
};

describe("SCRAM-SHA-256", () => {
  // RFC 7677, section 3.
  const NONCE = "rOprNGfwEbeRWgbNEkqO";
  const SERVER_FIRST = `r=${NONCE}%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096`;
  /** A SCRAM for the vector, after the client's first message. */
  const atFirst = (password = "pencil") => {
    const m = scram("user", password, { nonce: NONCE });
    say(m, "");
    return m;
  };
  /** After the client proof: the next message is the server's proof. */
  const atProof = () => {
    const m = atFirst();
    say(m, SERVER_FIRST);
    return m;
  };

  test("the RFC 7677 test vector", () => {
    const m = scram("user", "pencil", { nonce: NONCE });
    expect(m.name).toBe("SCRAM-SHA-256");
    expect(say(m, "")).toBe("n,,n=user,r=rOprNGfwEbeRWgbNEkqO");
    expect(say(m, SERVER_FIRST)).toBe(
      "c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,p=dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=",
    );
    expect(m.done?.()).toBe(false);
    expect(say(m, "v=6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=")).toBe("");
    expect(m.done?.()).toBe(true);
  });

  // No RFC has a SCRAM-SHA-512 example (draft-melnikov-scram-sha-512 says "TBD"). This
  // one has the RFC 7677 inputs, computed with Python's hashlib and hmac, from a script
  // that also gives the RFC 7677 SHA-256 output.
  test("SCRAM-SHA-512: the RFC 7677 inputs with SHA-512", () => {
    const m = scram("user", "pencil", { hash: "SHA-512", nonce: NONCE });
    expect(m.name).toBe("SCRAM-SHA-512");
    expect(say(m, "")).toBe("n,,n=user,r=rOprNGfwEbeRWgbNEkqO");
    expect(say(m, SERVER_FIRST)).toBe(
      "c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,p=gMGXRcevScNtxZ6/8lQYpGtnsNAc3mGcmNomv+xnoOMw+3R2xNJdMNnzMlTN8PPC6wdp6dybEmDYXYTxwnYPJQ==",
    );
    expect(say(m, "v=ZQnYEgWQMFmmsM8aQMF0nDDCy/AgCzkwk8CmMZYcMg0vSVlKDanekLtifDSeVGT4+5ZxXnJq199RVG2rR7N7Zw==")).toBe("");
    expect(m.done?.()).toBe(true);
  });

  test("a wrong server signature throws, and the exchange is not done", () => {
    const m = atProof();
    expect(() => say(m, "v=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")).toThrow(/SCRAM proof is wrong/);
    expect(m.done?.()).toBe(false);
  });

  test("an e= from the server is a refusal: no answer, the server's 904 comes next", () => {
    expect(say(atProof(), "e=invalid-proof")).toBeUndefined();
  });

  test("e= in place of the server-first message is a refusal too (Atheme: no SCRAM key, other digest)", () => {
    expect(say(atFirst(), "e=other-error")).toBeUndefined();
  });

  test("a last message with no v= throws", () => expect(() => say(atProof(), "")).toThrow(SaslAbort));

  test.each([
    ["a nonce that is not ours", "r=someoneelse,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096"],
    ["our nonce alone", "r=rOprNGfwEbeRWgbNEkqO,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096"],
    ["no salt", "r=rOprNGfwEbeRWgbNEkqOxyz,i=4096"],
    ["no rounds", "r=rOprNGfwEbeRWgbNEkqOxyz,s=W22ZaJ0SNY7soEsUEjb6gQ=="],
    ["too few rounds (RFC 7677 asks for 4096)", "r=rOprNGfwEbeRWgbNEkqOxyz,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4095"],
    ["too many rounds", "r=rOprNGfwEbeRWgbNEkqOxyz,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=1000000000"],
    ["an extension", "m=ext,r=rOprNGfwEbeRWgbNEkqOxyz,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096"],
  ])("a server-first message with %s throws", (_, first) => {
    expect(() => say(atFirst(), first)).toThrow(SaslAbort);
  });

  test("= and , in the account are escaped", () => {
    expect(say(scram("a=b,c", "pw", { nonce: "N" }), "")).toBe("n,,n=a=3Db=2Cc,r=N");
  });

  test("a random nonce, new for each exchange", () => {
    const nonce = (m: Mechanism) => say(m, "")!.split(",r=")[1];
    const [a, b] = [nonce(scram("u", "p")), nonce(scram("u", "p"))];
    expect(a!.length).toBeGreaterThanOrEqual(24);
    expect(a).not.toBe(b);
  });

  test("the account goes through SASLprep; one SASLprep refuses is sent as it is", () => {
    expect(say(scram("us\u00ADer", "pw", { nonce: "N" }), "")).toBe("n,,n=user,r=N");
    expect(say(scram("u\u0007", "pw", { nonce: "N" }), "")).toBe("n,,n=u\u0007,r=N");
  });

  test("the password goes through SASLprep: \u00ADpencil proves the same as pencil", () => {
    expect(say(atFirst("pen\u00ADcil"), SERVER_FIRST)).toEndWith(",p=dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=");
  });
});

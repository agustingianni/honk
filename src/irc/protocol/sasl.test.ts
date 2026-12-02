import { describe, expect, test } from "bun:test";
import { SaslAbort, scram } from "./sasl.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();
const say = (m: { respond(c: Uint8Array): Uint8Array }, challenge: string) => dec.decode(m.respond(enc.encode(challenge)));

describe("SCRAM-SHA-256", () => {
  // RFC 7677, section 3.
  const NONCE = "rOprNGfwEbeRWgbNEkqO";
  const SERVER_FIRST = `r=${NONCE}%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096`;
  /** A SCRAM for the vector, after the client proof: the next message is the server's proof. */
  const atProof = () => {
    const m = scram("user", "pencil", NONCE);
    say(m, "");
    say(m, SERVER_FIRST);
    return m;
  };

  test("the RFC 7677 test vector", () => {
    const m = scram("user", "pencil", NONCE);
    expect(m.name).toBe("SCRAM-SHA-256");
    expect(say(m, "")).toBe("n,,n=user,r=rOprNGfwEbeRWgbNEkqO");
    expect(say(m, SERVER_FIRST)).toBe(
      "c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,p=dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=",
    );
    expect(m.done?.()).toBe(false);
    expect(say(m, "v=6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=")).toBe("");
    expect(m.done?.()).toBe(true);
  });

  test("a wrong server signature throws, and the exchange is not done", () => {
    const m = atProof();
    expect(() => say(m, "v=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")).toThrow(/SCRAM proof is wrong/);
    expect(m.done?.()).toBe(false);
  });

  test("an e= from the server is a refusal: the account or password is wrong", () => {
    expect(() => say(atProof(), "e=invalid-proof")).toThrow(expect.objectContaining({ refused: true, message: "invalid-proof" }));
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
    const m = scram("user", "pencil", NONCE);
    say(m, "");
    expect(() => say(m, first)).toThrow(SaslAbort);
  });

  test("= and , in the account are escaped", () => {
    expect(say(scram("a=b,c", "pw", "N"), "")).toBe("n,,n=a=3Db=2Cc,r=N");
  });

  test("a random nonce, new for each exchange", () => {
    const nonce = (m: { respond(c: Uint8Array): Uint8Array }) => say(m, "").split(",r=")[1];
    const [a, b] = [nonce(scram("u", "p")), nonce(scram("u", "p"))];
    expect(a!.length).toBeGreaterThanOrEqual(24);
    expect(a).not.toBe(b);
  });

  test("the account goes through SASLprep; one SASLprep refuses is sent as it is", () => {
    expect(say(scram("us\u00ADer", "pw", "N"), "")).toBe("n,,n=user,r=N");
    expect(say(scram("u\u0007", "pw", "N"), "")).toBe("n,,n=u\u0007,r=N");
  });

  test("the password goes through SASLprep: \u00ADpencil proves the same as pencil", () => {
    const m = scram("user", "pen\u00ADcil", NONCE);
    say(m, "");
    expect(say(m, SERVER_FIRST)).toEndWith(",p=dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=");
  });
});

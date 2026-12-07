import { describe, expect, test } from "bun:test";
import { parseMessage } from "./message.ts";
import { Registration, stsOut, type Fatal, type RegConfig, type RegOut } from "./registration.ts";
import { external, plain, scram } from "./sasl.ts";

const WANT = ["server-time", "batch", "message-tags", "labeled-response", "draft/chathistory"];

/**
 * Plays a server conversation. Returns what the client sent, and the other outputs. A
 * "wait" output (SCRAM's answer to the server's first message) needs talkAsync.
 */
function talk(cfg: Partial<RegConfig>, server: string[]) {
  const p = play(cfg);
  for (const l of server) if (p.feed(l)) throw new Error(`a wait output after ${l}: use talkAsync`);
  return p.result();
}

/** talk, waiting for each "wait" output before the next server line, as the session does. */
async function talkAsync(cfg: Partial<RegConfig>, server: string[]) {
  const p = play(cfg);
  for (const l of server) {
    let wait = p.feed(l);
    while (wait) wait = p.take(await wait);
  }
  return p.result();
}

function play(cfg: Partial<RegConfig>) {
  const r = new Registration({ nick: "goose", username: "goose", realname: "Goose", tls: true, wanted: WANT, ...cfg });
  const sent: string[] = [];
  const events: RegOut[] = [];
  /** Keeps the outputs, and returns the promise of a "wait" among them. */
  const take = (outs: RegOut[]) => {
    let wait: Promise<RegOut[]> | undefined;
    for (const o of outs) {
      if (o.kind === "send") sent.push(o.line);
      else if (o.kind === "wait") wait = o.outs;
      else events.push(o);
    }
    return wait;
  };
  take(r.start());
  const feed = (l: string) => {
    const m = parseMessage(l);
    return m ? take(r.handle(m)) : undefined;
  };
  const result = () => {
    const fatal = events.find((e) => e.kind === "fatal");
    return {
      sent,
      events,
      r,
      fatalCode: fatal?.kind === "fatal" ? fatal.reason.code : undefined,
      registered: events.find((e) => e.kind === "registered"),
    };
  };
  return { take, feed, result };
}

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

describe("Registration", () => {
  test("CAP LS 302, PASS, NICK and USER at once", () => {
    expect(talk({ serverPassword: "pw" }, []).sent).toEqual(["CAP LS 302", "PASS pw", "NICK goose", "USER goose 0 * Goose"]);
  });

  test("a PING before 001 is answered", () => expect(talk({}, ["PING :ergo.test"]).sent.at(-1)).toBe("PONG ergo.test"));

  test("an LS on two lines with values; only offered caps from the list are asked for (#156)", () => {
    const { sent, r } = talk({}, [
      ":s CAP * LS * :batch ergo.chat/nope draft/multiline=max-bytes=4096,max-lines=100",
      ":s CAP * LS :server-time labeled-response",
    ]);
    expect(sent.at(-1)).toBe("CAP REQ :server-time batch labeled-response");
    expect(r.caps.offered.get("draft/multiline")).toBe("max-bytes=4096,max-lines=100");
  });

  test("an ACK split over lines, in another order: CAP END after the last name", () => {
    const { sent, registered } = talk({}, [
      ":s CAP * LS :server-time batch message-tags",
      ":s CAP * ACK :batch",
      ":s CAP * ACK :server-time message-tags",
      ":s 001 goose :Welcome",
    ]);
    expect(sent.slice(-2)).toEqual(["CAP REQ :server-time batch message-tags", "CAP END"]);
    expect(registered).toMatchObject({ kind: "registered", nick: "goose" });
  });

  test("a NAK of several names: each again alone, once; the real caps come back (#179)", () => {
    // The server offers a cap and then refuses it, as when a client asks for one it forbids.
    const { sent, registered, r } = talk({ wanted: [...WANT, "honk.test/bogus"] }, [
      ":s CAP * LS :server-time batch honk.test/bogus",
      ":s CAP * NAK :server-time batch honk.test/bogus",
      ":s CAP * ACK :server-time",
      ":s CAP * ACK :batch",
      ":s CAP * NAK :honk.test/bogus",
      ":s 001 goose :hi",
    ]);
    expect(sent.slice(3)).toEqual([
      "CAP REQ :server-time batch honk.test/bogus",
      "CAP REQ :server-time",
      "CAP REQ :batch",
      "CAP REQ :honk.test/bogus",
      "CAP END",
    ]);
    expect(registered?.kind).toBe("registered");
    expect([...r.caps.enabled]).toEqual(["server-time", "batch"]);
  });

  test("SASL PLAIN with a UTF-8 password (#159); CAP END after 903, not 900", () => {
    const { sent, registered } = talk({ sasl: [plain("goose", "pässwörd-日本")] }, [
      ":s CAP * LS :sasl=PLAIN,EXTERNAL batch",
      ":s CAP * ACK :batch sasl",
      "AUTHENTICATE +",
      ":s 900 goose goose!g@h goose :You are now logged in",
      ":s 903 goose :SASL authentication successful",
      ":s 001 goose :hi",
    ]);
    expect(sent.slice(3)).toEqual([
      "CAP REQ :batch sasl",
      "AUTHENTICATE PLAIN",
      "AUTHENTICATE " + b64("\0goose\0pässwörd-日本"),
      "CAP END",
    ]);
    expect(registered).toMatchObject({ account: "goose" });
  });

  test("900 alone is not success: CAP END waits for 903", () => {
    const { sent, r } = talk({ sasl: [plain("a", "b")] }, [
      ":s CAP * LS :sasl",
      ":s CAP * ACK :sasl",
      "AUTHENTICATE +",
      ":s 900 a a!a@h a :logged in",
    ]);
    expect(sent).not.toContain("CAP END");
    expect(r.saslWaiting).toBe(true);
  });

  test("saslWaiting is true from AUTHENTICATE <mechanism> until the result", () => {
    const { r } = talk({ sasl: [plain("a", "b")] }, [":s CAP * LS :sasl", ":s CAP * ACK :sasl"]);
    expect(r.saslWaiting).toBe(true);
    const m = parseMessage(":s 903 a :ok");
    if (m) r.handle(m);
    expect(r.saslWaiting).toBe(false);
  });

  test("a 400-byte payload ends with AUTHENTICATE +", () => {
    const { sent } = talk({ sasl: [plain("a", "x".repeat(297))] }, [":s CAP * LS :sasl", ":s CAP * ACK :sasl", "AUTHENTICATE +"]);
    expect(sent.at(-2)?.length).toBe("AUTHENTICATE ".length + 400);
    expect(sent.at(-1)).toBe("AUTHENTICATE +");
  });

  test("EXTERNAL sends an empty payload", () => {
    const { sent } = talk({ sasl: [external()] }, [":s CAP * LS :sasl=EXTERNAL", ":s CAP * ACK :sasl", "AUTHENTICATE +"]);
    expect(sent.slice(-2)).toEqual(["AUTHENTICATE EXTERNAL", "AUTHENTICATE +"]);
  });

  test("906 that honk did not cause: retry, not a stop (Solanum with its services down)", () => {
    const { events, fatalCode } = talk({ sasl: [plain("a", "b")] }, [
      ":s CAP * LS :sasl",
      ":s CAP * ACK :sasl",
      ":irc.solanum.lab 906 a :SASL authentication aborted",
    ]);
    expect(fatalCode).toBeUndefined();
    expect(events).toEqual([
      { kind: "retry", why: "the server's SASL service is not answering (906 SASL authentication aborted)" },
    ]);
  });

  test.each(["902", "903", "904", "905", "906", "907", "908"])("a stray %s before honk sends AUTHENTICATE is ignored (#666)", (n) => {
    // No SASL set: a stray numeric before CAP LS.
    const none = talk({}, [`:s ${n} * :x`, ":s CAP * LS :batch", ":s CAP * ACK :batch", ":s 001 goose :Welcome"]);
    expect(none.events.filter((e) => e.kind !== "registered")).toEqual([]);
    expect(none.sent.filter((l) => l === "CAP END")).toHaveLength(1);
    expect(none.registered).toBeDefined();
    // SASL set, but the numeric comes before the REQ reply: honk still logs in.
    const early = talk({ sasl: [plain("a", "b")] }, [":s CAP * LS :sasl", `:s ${n} * :x`, ":s CAP * ACK :sasl"]);
    expect(early.events).toEqual([]);
    expect(early.sent.at(-1)).toBe("AUTHENTICATE PLAIN");
  });

  test("a stray 904 after a SASL login that worked is ignored (#666)", () => {
    const { fatalCode, registered } = talk({ sasl: [plain("a", "b")] }, [
      ":s CAP * LS :sasl",
      ":s CAP * ACK :sasl",
      "AUTHENTICATE +",
      ":s 903 * :SASL authentication successful",
      ":s 904 * :SASL authentication failed",
      ":s 001 goose :Welcome",
    ]);
    expect(fatalCode).toBeUndefined();
    expect(registered).toBeDefined();
  });

  const fatalCases: [string, Partial<RegConfig>, string[], Fatal["code"]][] = [
    ["a password and no sasl cap (#151)", { sasl: [plain("a", "b")] }, [":s CAP * LS :batch"], "sasl-unavailable"],
    ["mechanism not offered", { sasl: [plain("a", "b")] }, [":s CAP * LS :sasl=EXTERNAL"], "sasl-mech-unavailable"],
    [
      "904",
      { sasl: [plain("a", "b")] },
      [":s CAP * LS :sasl", ":s CAP * ACK :sasl", "AUTHENTICATE +", ":s 904 * :SASL authentication failed"],
      "sasl-failed",
    ],
    [
      "908",
      { sasl: [plain("a", "b")] },
      [":s CAP * LS :sasl", ":s CAP * ACK :sasl", ":s 908 * EXTERNAL :are available SASL mechanisms"],
      "sasl-mech-unavailable",
    ],
    ["no CAP at all, with SASL set", { sasl: [plain("a", "b")] }, [":s 421 * CAP :Unknown command"], "sasl-unavailable"],
    ["432 at login", {}, [":s 432 * john.smith :Erroneous nickname"], "nick-refused"],
    ["464", {}, [":soju 464 * :Authentication required"], "password-refused"],
    ["465", {}, [":s 465 * :You're banned!"], "banned"],
  ];
  for (const [name, cfg, lines, code] of fatalCases) {
    test(`fatal: ${name}`, () => expect(talk(cfg, lines).fatalCode).toBe(code));
  }

  test("a mechanism list without honk's mechanism: no AUTHENTICATE, and the fatal names both (#157)", () => {
    const { sent, events } = talk({ sasl: [plain("a", "b")] }, [":s CAP * LS :sasl=EXTERNAL"]);
    expect(sent.some((l) => l.startsWith("AUTHENTICATE"))).toBe(false);
    expect(events.find((e) => e.kind === "fatal")).toMatchObject({ reason: { wanted: "PLAIN", offered: ["EXTERNAL"] } });
    const ext = talk({ sasl: [external()] }, [":s CAP * LS :sasl", ":s CAP * ACK :sasl", ":s 908 * PLAIN :are available SASL mechanisms"]);
    expect(ext.events.find((e) => e.kind === "fatal")).toMatchObject({ reason: { wanted: "EXTERNAL", offered: ["PLAIN"] } });
  });

  describe("SCRAM-SHA-256 (#376)", () => {
    // RFC 7677, section 3.
    const NONCE = "rOprNGfwEbeRWgbNEkqO";
    const FIRST = `r=${NONCE}%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096`;
    const FINAL = "c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,p=dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=";
    const PROOF = "v=6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=";
    const both = () => ({ sasl: [scram("user", "pencil", { nonce: NONCE }), plain("user", "pencil")] });
    /** The lines up to the server's first message: honk's next line is its proof. */
    /** CAP LS with `mechs` as the sasl value (none: no value), and the ACK. */
    const lsAck = (mechs?: string) => [`:s CAP * LS :sasl${mechs ? `=${mechs}` : ""}`, ":s CAP * ACK :sasl"];
    const toFinal = (mechs = "PLAIN,SCRAM-SHA-256") => [...lsAck(mechs), "AUTHENTICATE +", `AUTHENTICATE ${b64(FIRST)}`];
    const unb64 = (line: string) => Buffer.from(line.slice("AUTHENTICATE ".length), "base64").toString();

    test("offered: SCRAM instead of PLAIN, a full exchange, CAP END after 903", async () => {
      const { sent, r } = await talkAsync(both(), [
        ...toFinal(),
        `AUTHENTICATE ${b64(PROOF)}`,
        ":s 903 user :SASL authentication successful",
      ]);
      expect(sent.slice(4)).toEqual([
        "AUTHENTICATE SCRAM-SHA-256",
        `AUTHENTICATE ${b64(`n,,n=user,r=${NONCE}`)}`,
        `AUTHENTICATE ${b64(FINAL)}`,
        "AUTHENTICATE +",
        "CAP END",
      ]);
      expect(r.mechanism?.name).toBe("SCRAM-SHA-256");
    });

    test("not in the list, or no list: PLAIN as before", () => {
      for (const mechs of ["PLAIN", undefined]) {
        const { sent, r } = talk(both(), lsAck(mechs));
        expect(sent.at(-1)).toBe("AUTHENTICATE PLAIN");
        expect(r.mechanism?.name).toBe("PLAIN");
      }
    });

    test("a wrong server proof: AUTHENTICATE * and a fatal, no PLAIN retry", async () => {
      const { sent, events } = await talkAsync(both(), [
        ...toFinal(),
        `AUTHENTICATE ${b64("v=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")}`,
        ":s 906 user :SASL authentication aborted",
      ]);
      expect(sent.at(-1)).toBe("AUTHENTICATE *");
      expect(sent).not.toContain("AUTHENTICATE PLAIN");
      expect(sent).not.toContain("CAP END");
      expect(events).toEqual([{ kind: "fatal", reason: { code: "sasl-aborted", text: expect.stringContaining("SCRAM proof is wrong") } }]);
    });

    // Atheme, seen in the lab: "AUTHENTICATE e=..." and then the 904 at once.
    test("e= in the server's last message: honk sends nothing and waits for the 904, which decides", async () => {
      const { sent, events } = await talkAsync(both(), [...toFinal("SCRAM-SHA-256"), `AUTHENTICATE ${b64("e=invalid-proof")}`]);
      expect(sent.at(-1)).toBe(`AUTHENTICATE ${b64(FINAL)}`);
      expect(events).toEqual([]);
      const after = await talkAsync(both(), [...toFinal("SCRAM-SHA-256"), `AUTHENTICATE ${b64("e=invalid-proof")}`, ":s 904 user :SASL authentication failed"]);
      expect(after.events).toEqual([{ kind: "fatal", reason: { code: "sasl-failed", numeric: "904", text: "SASL authentication failed" } }]);
    });

    test("e=other-error in place of the server-first message (an Atheme account with no SCRAM key): PLAIN after the 904", () => {
      const { sent, fatalCode } = talk(both(), [
        ...lsAck("PLAIN,SCRAM-SHA-256"),
        "AUTHENTICATE +",
        `AUTHENTICATE ${b64("e=other-error")}`,
        ":s 904 user :SASL authentication failed",
        "AUTHENTICATE +",
        ":s 903 user :SASL authentication successful",
      ]);
      expect(fatalCode).toBeUndefined();
      expect(sent).not.toContain("AUTHENTICATE *");
      expect(sent.slice(-3)).toEqual(["AUTHENTICATE PLAIN", "AUTHENTICATE " + b64("\0user\0pencil"), "CAP END"]);
    });

    test("904 to SCRAM under sasl: PLAIN on the same connection, then 903 (no SCRAM key for the account)", async () => {
      const { sent, r, fatalCode } = await talkAsync(both(), [
        ...toFinal(),
        ":s 904 user :SASL authentication failed",
        "AUTHENTICATE +",
        ":s 903 user :SASL authentication successful",
      ]);
      expect(fatalCode).toBeUndefined();
      expect(sent.slice(-4)).toEqual(["AUTHENTICATE " + b64(FINAL), "AUTHENTICATE PLAIN", "AUTHENTICATE " + b64("\0user\0pencil"), "CAP END"]);
      expect(r.mechanism?.name).toBe("PLAIN");
    });

    test("a second 904, after the PLAIN retry, is sasl-failed", () => {
      const { sent, events } = talk(both(), [
        ...lsAck("PLAIN,SCRAM-SHA-256"),
        ":s 904 user :SASL authentication failed",
        "AUTHENTICATE +",
        ":s 904 user :SASL authentication failed",
      ]);
      expect(sent.filter((l) => l === "AUTHENTICATE PLAIN").length).toBe(1);
      expect(events).toEqual([{ kind: "fatal", reason: { code: "sasl-failed", numeric: "904", text: "SASL authentication failed" } }]);
    });

    test("904 with no PLAIN in the list, or with authMethod scram: sasl-failed, no PLAIN; the hint only for scram", () => {
      const cases: [Partial<RegConfig>, string, object][] = [
        [both(), "SCRAM-SHA-256", {}],
        [{ sasl: [scram("user", "pencil", { nonce: NONCE })] }, "PLAIN,SCRAM-SHA-256", { plainMayWork: true }],
        [{ sasl: [scram("user", "pencil", { nonce: NONCE })] }, "SCRAM-SHA-256", {}],
      ];
      for (const [cfg, mechs, hint] of cases) {
        const { sent, events } = talk(cfg, [...lsAck(mechs), ":s 904 user :SASL authentication failed"]);
        expect(sent).not.toContain("AUTHENTICATE PLAIN");
        expect(events).toEqual([{ kind: "fatal", reason: { code: "sasl-failed", numeric: "904", text: "SASL authentication failed", ...hint } }]);
      }
    });

    test("903 before the server's proof: a fatal, no CAP END", async () => {
      const { sent, fatalCode } = await talkAsync(both(), [
        ...toFinal("SCRAM-SHA-256"),
        ":s 903 user :SASL authentication successful",
      ]);
      expect(fatalCode).toBe("sasl-aborted");
      expect(sent).not.toContain("CAP END");
    });

    test("a server message in 400-byte chunks is put back together", async () => {
      const long = `${FIRST},x=${"a".repeat(500)}`;
      const chunks = b64(long).match(/.{1,400}/g)!;
      const { sent } = await talkAsync(both(), [
        ...lsAck("SCRAM-SHA-256"),
        "AUTHENTICATE +",
        ...chunks.map((c) => `AUTHENTICATE ${c}`),
      ]);
      // The extra attribute is in the signed text, so the proof is not the vector's.
      expect(chunks.length).toBe(2);
      expect(unb64(sent.at(-1)!)).toStartWith(FINAL.slice(0, FINAL.indexOf(",p=") + 3));
    });

    test("a server message of exactly 800 base64 letters ends with AUTHENTICATE +", async () => {
      const long = `${FIRST},x=`.padEnd(600, "a");
      const chunks = b64(long).match(/.{1,400}/g)!;
      expect(chunks.map((c) => c.length)).toEqual([400, 400]);
      const lines = [...lsAck("SCRAM-SHA-256"), "AUTHENTICATE +", ...chunks.map((c) => `AUTHENTICATE ${c}`)];
      expect((await talkAsync(both(), lines)).sent.at(-1)).toBe(`AUTHENTICATE ${b64(`n,,n=user,r=${NONCE}`)}`);
      expect(unb64((await talkAsync(both(), [...lines, "AUTHENTICATE +"])).sent.at(-1)!)).toStartWith("c=biws,");
    });

    test("authMethod scram on a server without it: the fatal names SCRAM-SHA-256", () => {
      const { events } = talk({ sasl: [scram("user", "pencil")] }, [":s CAP * LS :sasl=PLAIN"]);
      expect(events.find((e) => e.kind === "fatal")).toMatchObject({ reason: { wanted: "SCRAM-SHA-256", offered: ["PLAIN"] } });
    });

    describe("SCRAM-SHA-512 too, best first", () => {
      /** As the session builds "sasl" and "scram". */
      const sasl = () => ({ sasl: [scram("u", "p", { hash: "SHA-512" }), scram("u", "p"), plain("u", "p")] });
      const scramOnly = () => ({ sasl: [scram("u", "p", { hash: "SHA-512" }), scram("u", "p")] });

      test.each([
        ["Libera", "ECDSA-NIST256P-CHALLENGE,EXTERNAL,PLAIN,SCRAM-SHA-512", "SCRAM-SHA-512"],
        ["both SCRAMs", "PLAIN,SCRAM-SHA-256,SCRAM-SHA-512", "SCRAM-SHA-512"],
        ["Ergo", "PLAIN,EXTERNAL,SCRAM-SHA-256", "SCRAM-SHA-256"],
      ])("%s: sasl asks for the best mechanism the server lists", (_, list, first) => {
        const { sent } = talk(sasl(), lsAck(list));
        expect(sent.at(-1)).toBe(`AUTHENTICATE ${first}`);
      });

      test("904: one SCRAM, then PLAIN, then sasl-failed: a wrong password costs two tries, not three", () => {
        const { sent, fatalCode } = talk(sasl(), [
          ...lsAck("PLAIN,SCRAM-SHA-256,SCRAM-SHA-512"),
          ":s 904 u :SASL authentication failed",
          ":s 904 u :SASL authentication failed",
        ]);
        expect(sent.filter((l) => /^AUTHENTICATE [A-Z]/.test(l))).toEqual(["AUTHENTICATE SCRAM-SHA-512", "AUTHENTICATE PLAIN"]);
        expect(fatalCode).toBe("sasl-failed");
      });

      test("scram on a server with both: a 904 to SCRAM-SHA-512 is sasl-failed, no SCRAM-SHA-256", () => {
        const { sent, fatalCode } = talk(scramOnly(), [
          ...lsAck("PLAIN,SCRAM-SHA-256,SCRAM-SHA-512"),
          ":s 904 u :SASL authentication failed",
        ]);
        expect(sent).not.toContain("AUTHENTICATE SCRAM-SHA-256");
        expect(fatalCode).toBe("sasl-failed");
      });

      test("no list in CAP LS, then 908 with one: the listed mechanism after the 904", () => {
        const { sent, fatalCode } = talk(scramOnly(), [
          ...lsAck(),
          ":s 908 u PLAIN,EXTERNAL,SCRAM-SHA-512 :are available SASL mechanisms",
          ":s 904 u :SASL authentication failed",
        ]);
        expect(fatalCode).toBeUndefined();
        expect(sent.filter((l) => /^AUTHENTICATE [A-Z]/.test(l))).toEqual(["AUTHENTICATE SCRAM-SHA-256", "AUTHENTICATE SCRAM-SHA-512"]);
      });

      test("908 that lists only the refused one, or none of honk's, is still sasl-mech-unavailable", () => {
        for (const list of ["SCRAM-SHA-256", "EXTERNAL"]) {
          const { fatalCode } = talk(scramOnly(), [...lsAck(), `:s 908 u ${list} :are available SASL mechanisms`]);
          expect(fatalCode).toBe("sasl-mech-unavailable");
        }
      });

      test("scram: SCRAM-SHA-512 on Libera; on a PLAIN-only server the fatal names both", () => {
        expect(talk(scramOnly(), [...lsAck("PLAIN,SCRAM-SHA-512")]).sent.at(-1)).toBe("AUTHENTICATE SCRAM-SHA-512");
        const { events } = talk(scramOnly(), [":s CAP * LS :sasl=PLAIN"]);
        expect(events.find((e) => e.kind === "fatal")).toMatchObject({ reason: { wanted: "SCRAM-SHA-512 or SCRAM-SHA-256", offered: ["PLAIN"] } });
      });

      test("scram: a 904 to SCRAM-SHA-512 on Libera is sasl-failed with the PLAIN hint, and no PLAIN", () => {
        const { sent, events } = talk(scramOnly(), [
          ...lsAck("PLAIN,SCRAM-SHA-512"),
          ":s 904 u :SASL authentication failed",
        ]);
        expect(sent).not.toContain("AUTHENTICATE PLAIN");
        expect(events).toEqual([{ kind: "fatal", reason: { code: "sasl-failed", numeric: "904", text: "SASL authentication failed", plainMayWork: true } }]);
      });

      test("no list: sasl is used", () => {
        expect(talk(sasl(), [...lsAck()]).sent.at(-1)).toBe("AUTHENTICATE PLAIN");
        expect(talk(scramOnly(), [...lsAck()]).sent.at(-1)).toBe("AUTHENTICATE SCRAM-SHA-256");
      });
    });
  });

  test("433 three times adds _, the fourth is fatal (#166); InspIRCd's overrule (3 params) names the nick", () => {
    const { sent, events } = talk({}, [
      ":s 433 * goose :Nickname is already in use",
      ":s 433 * goose_ :Nickname is already in use",
      ":insp 433 goose__ goose__ :Nickname overruled.",
      ":s 437 * goose___ :Nick is temporarily unavailable",
    ]);
    expect(sent.filter((l) => l.startsWith("NICK"))).toEqual(["NICK goose", "NICK goose_", "NICK goose__", "NICK goose___"]);
    expect(events.map((e) => (e.kind === "nick-retry" ? e.tried : e.kind))).toEqual(["goose", "goose_", "goose__", "fatal"]);
  });

  test("NICKLEN 5: a 432 for a retry nick tries the configured nick's length; a 432 for goose itself stays fatal", () => {
    /** A server that refuses nicks over 5 characters with 432 and `taken` with 433. */
    const nicklen5 = (taken: string[]) => {
      const r = new Registration({ nick: "goose", username: "goose", realname: "Goose", tls: true, wanted: WANT });
      const nicks: string[] = [];
      const outs = [...r.start()];
      for (let o = outs.shift(); o; o = outs.shift()) {
        if (o.kind === "fatal") return [...nicks, o.reason.code];
        if (o.kind === "registered") return [...nicks, `registered ${o.nick}`];
        if (o.kind !== "send" || !o.line.startsWith("NICK ")) continue;
        const nick = o.line.slice(5);
        nicks.push(nick);
        const reply =
          nick.length > 5
            ? `:s 432 * ${nick} :Erroneous nickname`
            : taken.includes(nick)
              ? `:s 433 * ${nick} :Nickname is already in use`
              : `:s 001 ${nick} :Welcome`;
        const m = parseMessage(reply);
        if (m) outs.push(...r.handle(m));
      }
      return nicks;
    };
    expect(nicklen5(["goose"])).toEqual(["goose", "goose_", "goos_", "registered goos_"]);
    expect(nicklen5(["goose", "goos_"])).toEqual(["goose", "goose_", "goos_", "goo__", "registered goo__"]);
    expect(nicklen5(["goose", "goos_", "goo__"])).toEqual(["goose", "goose_", "goos_", "goo__", "nick-refused"]);
    expect(talk({}, [":s 432 * goose :Erroneous nickname"]).fatalCode).toBe("nick-refused");
  });

  test("altNicks: when every alternative is refused, honk adds _ to the nick as before (#364)", () => {
    const { sent, fatalCode } = talk({ altNicks: ["gooseirc", "honker"] }, [
      ":s 433 * goose :Nickname is already in use",
      ":s 433 * gooseirc :Nickname is already in use",
      ":s 437 * honker :Nick is temporarily unavailable",
      ":s 433 * goose_ :Nickname is already in use",
      ":s 433 * goose__ :Nickname is already in use",
      ":s 433 * goose___ :Nickname is already in use",
    ]);
    expect(sent.filter((l) => l.startsWith("NICK"))).toEqual([
      "NICK goose",
      "NICK gooseirc",
      "NICK honker",
      "NICK goose_",
      "NICK goose__",
      "NICK goose___",
    ]);
    expect(fatalCode).toBe("nick-refused");
  });

  test("altNicks: a 432 for an alternative moves on, and the made-up nicks keep their full length (#364)", () => {
    const { sent, registered } = talk({ altNicks: ["goose!", "gooseirc"] }, [
      ":s 433 * goose :Nickname is already in use",
      ":s 432 * goose! :Erroneous nickname",
      ":s 433 * gooseirc :Nickname is already in use",
      ":s 433 * goose_ :Nickname is already in use",
      ":s 001 goose__ :Welcome",
    ]);
    expect(sent.filter((l) => l.startsWith("NICK"))).toEqual(["NICK goose", "NICK goose!", "NICK gooseirc", "NICK goose_", "NICK goose__"]);
    expect(registered).toMatchObject({ nick: "goose__" });
  });

  test("altNicks: a 432 for the configured nick (a reserved nick) moves on to the alternatives (#364)", () => {
    const reserved = ":s 432 * goose :Erroneous Nickname: Reserved for services";
    const ok = talk({ altNicks: ["gooseirc"] }, [reserved, ":s 001 gooseirc :Welcome"]);
    expect(ok.sent.filter((l) => l.startsWith("NICK"))).toEqual(["NICK goose", "NICK gooseirc"]);
    expect(ok.registered).toMatchObject({ nick: "gooseirc" });
    // honk does not change a nick the server called erroneous: no goose_ after the alternatives.
    const none = talk({ altNicks: ["gooseirc"] }, [reserved, ":s 433 * gooseirc :Nickname is already in use"]);
    expect(none.sent.filter((l) => l.startsWith("NICK"))).toEqual(["NICK goose", "NICK gooseirc"]);
    expect(none.fatalCode).toBe("nick-refused");
  });

  test("altNicks: honk never sends a nick twice, an alternative that is the nick or a made-up one (#364)", () => {
    const taken = (n: string) => `:s 433 * ${n} :Nickname is already in use`;
    const { sent, fatalCode } = talk({ altNicks: ["goose", "goose_", "gooseirc", "gooseirc"] }, [
      taken("goose"),
      taken("goose_"),
      taken("gooseirc"),
      taken("goose__"),
      taken("goose___"),
    ]);
    expect(sent.filter((l) => l.startsWith("NICK"))).toEqual(["NICK goose", "NICK goose_", "NICK gooseirc", "NICK goose__", "NICK goose___"]);
    expect(fatalCode).toBe("nick-refused");
  });

  test("altNicks: nicks that differ only by rfc1459 case are one nick, as the server sees them (#364)", () => {
    const { sent } = talk({ altNicks: ["Goose[m]", "goose{M}", "gooseirc"] }, [
      ":s 433 * goose :Nickname is already in use",
      ":s 433 * Goose[m] :Nickname is already in use",
    ]);
    expect(sent.filter((l) => l.startsWith("NICK"))).toEqual(["NICK goose", "NICK Goose[m]", "NICK gooseirc"]);
  });

  test("433 with two params uses our own nick", () => {
    expect(talk({}, [":s 433 goose :Nickname overruled."]).events[0]).toMatchObject({ kind: "nick-retry", tried: "goose" });
  });

  test("STS on a plain link: move to TLS before anything else", () => {
    const { sent, events } = talk({ tls: false }, [":s CAP * LS :sts=port=16697,duration=300 batch"]);
    expect(events).toEqual([{ kind: "sts-upgrade", port: 16697 }]);
    expect(sent).not.toContain("CAP END");
  });

  test("STS on TLS: the policy is reported", () => {
    expect(talk({}, [":s CAP * LS :sts=duration=300 batch"]).events[0]).toEqual({ kind: "sts-policy", duration: 300 });
  });

  test("STS: a broken value counts as no policy, so it can't remove or bend one", () => {
    // The sts spec: "If any required part is missing ... continue as if no STS policy was advertised."
    for (const v of ["duration=", "duration=1.5", "duration=-5", "duration=0x10", "duration= 300", "duration=abc", "duration=300,duration=0"]) {
      expect([v, stsOut(v, true)]).toEqual([v, undefined]);
    }
    for (const v of ["port=", "port=0", "port=70000", "port=6697.5", "port=0x1a0b", "port=6697,port=6698"]) {
      expect([v, stsOut(v, false)]).toEqual([v, undefined]);
    }
  });

  test("STS: the duration is at most one year, like Chrome's HSTS max-age", () => {
    expect(stsOut("duration=1e400", true)).toBeUndefined();
    expect(stsOut("duration=99999999999999999999", true)).toEqual({ kind: "sts-policy", duration: 31_536_000 });
    expect(stsOut("duration=0", true)).toEqual({ kind: "sts-policy", duration: 0 });
    expect(stsOut("port=6697,duration=300,preload,future=x", true)).toEqual({ kind: "sts-policy", duration: 300 });
    // "at most once" is about the spec's own keys: a repeated unknown one is skipped like any other.
    expect(stsOut("duration=300,foo=1,foo=2", true)).toEqual({ kind: "sts-policy", duration: 300 });
    expect(stsOut("port=6697,x,x", false)).toEqual({ kind: "sts-upgrade", port: 6697 });
    expect(stsOut("duration=300,preload,preload", true)).toBeUndefined();
  });

  describe("holding a password on a plain link: look for STS first", () => {
    const hold = { tls: false, serverPassword: "hunter2", plaintextHold: { address: "203.0.113.5" } } as const;
    const stop = { kind: "fatal", reason: { code: "plaintext-password", address: "203.0.113.5" } } as const;

    test("only CAP LS goes out: no PASS, NICK or USER", () => {
      expect(talk(hold, []).sent).toEqual(["CAP LS 302"]);
    });

    test("an sts port in CAP LS moves to TLS, and nothing else goes out", () => {
      const { sent, events } = talk(hold, [":s CAP * LS * :batch", ":s CAP * LS :sts=port=6697,duration=300 sasl"]);
      expect(events).toEqual([{ kind: "sts-upgrade", port: 6697 }]);
      expect(sent).toEqual(["CAP LS 302"]);
    });

    test("CAP LS without sts stops, with the address, and nothing else goes out", () => {
      const { sent, events } = talk(hold, [":s NOTICE * :*** Looking up your hostname...", ":s CAP * LS :batch sasl"]);
      expect(events).toEqual([stop]);
      expect(sent).toEqual(["CAP LS 302"]);
    });

    test.each([":s 421 * CAP :Unknown command", ":s 451 * :You have not registered"])(
      "a server without CAP (%s) stops, and nothing else goes out",
      (line) => {
        const { sent, events } = talk(hold, [line]);
        expect(events).toEqual([stop]);
        expect(sent).toEqual(["CAP LS 302"]);
      },
    );

    test("a PING is still answered", () => {
      expect(talk(hold, [":s PING :abc"]).sent).toEqual(["CAP LS 302", "PONG abc"]);
    });

    test("capIgnored does not lift the hold: still CAP LS alone", () => {
      expect(talk({ ...hold, capIgnored: true }, []).sent).toEqual(["CAP LS 302"]);
    });

    test("a 451 for the PONG is not a server without CAP: no stop", () => {
      const { events } = talk(hold, [":s PING :abc", ":s 451 * PONG :You have not registered"]);
      expect(events).toEqual([]);
    });
  });

  describe("a password that may go out on a plain link: wait for CAP LS first (#514)", () => {
    const plainPass = { tls: false, serverPassword: "hunter2" } as const;

    test("only CAP LS goes out at first", () => {
      expect(talk(plainPass, []).sent).toEqual(["CAP LS 302"]);
    });

    test("a whole CAP LS without sts: PASS, NICK and USER, then the REQ, and a login", () => {
      const { sent, registered } = talk(plainPass, [
        ":s NOTICE * :*** Looking up your hostname...",
        ":s CAP * LS * :batch",
        ":s CAP * LS :server-time",
        ":s CAP * ACK :batch server-time",
        ":s 001 goose :Welcome",
      ]);
      expect(sent).toEqual([
        "CAP LS 302",
        "PASS hunter2",
        "NICK goose",
        "USER goose 0 * Goose",
        "CAP REQ :server-time batch",
        "CAP END",
      ]);
      expect(registered).toMatchObject({ kind: "registered", nick: "goose" });
    });

    test("an sts port in CAP LS moves to TLS, and no PASS goes out", () => {
      const { sent, events } = talk(plainPass, [":s CAP * LS :sts=port=6697,duration=300 batch"]);
      expect(events).toEqual([{ kind: "sts-upgrade", port: 6697 }]);
      expect(sent).toEqual(["CAP LS 302"]);
    });

    test.each([":s 421 * CAP :Unknown command", ":s 451 * :You have not registered"])(
      "a server without CAP (%s) gets PASS, NICK and USER, and no CAP END",
      (line) => {
        const { sent, registered } = talk(plainPass, [line, ":s 001 goose :Welcome"]);
        expect(sent).toEqual(["CAP LS 302", "PASS hunter2", "NICK goose", "USER goose 0 * Goose"]);
        expect(registered).toMatchObject({ kind: "registered", nick: "goose" });
      },
    );

    test("a 451 for another command (the PONG to an early PING) is not a server without CAP: sts still wins", () => {
      const { sent, events } = talk(plainPass, [
        ":s PING :cookie",
        ":s 451 * PONG :You have not registered",
        ":s CAP * LS :sts=port=6697",
      ]);
      expect(sent).toEqual(["CAP LS 302", "PONG cookie"]);
      expect(events).toEqual([{ kind: "sts-upgrade", port: 6697 }]);
    });
  });

  describe("draft/pre-away (#381)", () => {
    const wanted = [...WANT, "draft/pre-away"];

    test("with the cap and an away text: AWAY just before CAP END", () => {
      const { sent, r } = talk({ wanted, away: "out for lunch" }, [":s CAP * LS :batch draft/pre-away", ":s CAP * ACK :batch draft/pre-away"]);
      expect(sent.slice(-3)).toEqual(["CAP REQ :batch draft/pre-away", "AWAY :out for lunch", "CAP END"]);
      expect(r.awaySent).toBe(true);
    });

    test("with SASL: AWAY after 903, before CAP END", () => {
      const { sent } = talk({ wanted, away: "lunch", sasl: [plain("goose", "pw")] }, [
        ":s CAP * LS :sasl draft/pre-away",
        ":s CAP * ACK :draft/pre-away sasl",
        "AUTHENTICATE +",
        ":s 903 goose :SASL authentication successful",
      ]);
      expect(sent.slice(-3)).toEqual(["AUTHENTICATE " + b64("\0goose\0pw"), "AWAY lunch", "CAP END"]);
    });

    test("without an away text: no AWAY", () => {
      const { sent, r } = talk({ wanted }, [":s CAP * LS :draft/pre-away", ":s CAP * ACK :draft/pre-away"]);
      expect(sent.slice(-2)).toEqual(["CAP REQ :draft/pre-away", "CAP END"]);
      expect(r.awaySent).toBe(false);
    });

    test("without the cap: no AWAY before CAP END", () => {
      const offered = talk({ wanted, away: "lunch" }, [":s CAP * LS :batch", ":s CAP * ACK :batch"]).sent;
      expect(offered.slice(-2)).toEqual(["CAP REQ :batch", "CAP END"]);
      const refused = talk({ wanted, away: "lunch" }, [":s CAP * LS :draft/pre-away", ":s CAP * NAK :draft/pre-away"]);
      expect(refused.sent.slice(-2)).toEqual(["CAP REQ :draft/pre-away", "CAP END"]);
      expect(refused.r.awaySent).toBe(false);
    });
  });

  test("no wanted cap offered: CAP END at once", () => expect(talk({}, [":s CAP * LS :foo"]).sent.at(-1)).toBe("CAP END"));

  test("001 sets the nick from params[0] (soju uses the nick of its network)", () => {
    expect(talk({}, [":s CAP * LS :foo", ":soju 001 goose :Welcome"]).registered).toMatchObject({ nick: "goose" });
  });
});

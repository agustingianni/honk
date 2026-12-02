import { describe, expect, test } from "bun:test";
import { parseMessage } from "./message.ts";
import { Registration, stsOut, type Fatal, type RegConfig, type RegOut } from "./registration.ts";
import { external, plain } from "./sasl.ts";

const WANT = ["server-time", "batch", "message-tags", "labeled-response", "draft/chathistory"];

/** Plays a server conversation. Returns what the client sent, and the other outputs. */
function talk(cfg: Partial<RegConfig>, server: string[]) {
  const r = new Registration({ nick: "goose", username: "goose", realname: "Goose", tls: true, wanted: WANT, ...cfg });
  const sent: string[] = [];
  const events: RegOut[] = [];
  const take = (outs: RegOut[]) => {
    for (const o of outs) {
      if (o.kind === "send") sent.push(o.line);
      else events.push(o);
    }
  };
  take(r.start());
  for (const l of server) {
    const m = parseMessage(l);
    if (m) take(r.handle(m));
  }
  const fatal = events.find((e) => e.kind === "fatal");
  return {
    sent,
    events,
    r,
    fatalCode: fatal?.kind === "fatal" ? fatal.reason.code : undefined,
    registered: events.find((e) => e.kind === "registered"),
  };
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
    const { sent, registered } = talk({ sasl: plain("goose", "pässwörd-日本") }, [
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
    const { sent, r } = talk({ sasl: plain("a", "b") }, [
      ":s CAP * LS :sasl",
      ":s CAP * ACK :sasl",
      "AUTHENTICATE +",
      ":s 900 a a!a@h a :logged in",
    ]);
    expect(sent).not.toContain("CAP END");
    expect(r.saslWaiting).toBe(true);
  });

  test("saslWaiting is true from AUTHENTICATE <mechanism> until the result", () => {
    const { r } = talk({ sasl: plain("a", "b") }, [":s CAP * LS :sasl", ":s CAP * ACK :sasl"]);
    expect(r.saslWaiting).toBe(true);
    const m = parseMessage(":s 903 a :ok");
    if (m) r.handle(m);
    expect(r.saslWaiting).toBe(false);
  });

  test("a 400-byte payload ends with AUTHENTICATE +", () => {
    const { sent } = talk({ sasl: plain("a", "x".repeat(297)) }, [":s CAP * LS :sasl", ":s CAP * ACK :sasl", "AUTHENTICATE +"]);
    expect(sent.at(-2)?.length).toBe("AUTHENTICATE ".length + 400);
    expect(sent.at(-1)).toBe("AUTHENTICATE +");
  });

  test("EXTERNAL sends an empty payload", () => {
    const { sent } = talk({ sasl: external() }, [":s CAP * LS :sasl=EXTERNAL", ":s CAP * ACK :sasl", "AUTHENTICATE +"]);
    expect(sent.slice(-2)).toEqual(["AUTHENTICATE EXTERNAL", "AUTHENTICATE +"]);
  });

  test("906 that honk did not cause: retry, not a stop (Solanum with its services down)", () => {
    const { events, fatalCode } = talk({ sasl: plain("a", "b") }, [
      ":s CAP * LS :sasl",
      ":s CAP * ACK :sasl",
      ":irc.solanum.lab 906 a :SASL authentication aborted",
    ]);
    expect(fatalCode).toBeUndefined();
    expect(events).toEqual([
      { kind: "retry", why: "the server's SASL service is not answering (906 SASL authentication aborted)" },
    ]);
  });

  const fatalCases: [string, Partial<RegConfig>, string[], Fatal["code"]][] = [
    ["a password and no sasl cap (#151)", { sasl: plain("a", "b") }, [":s CAP * LS :batch"], "sasl-unavailable"],
    ["mechanism not offered", { sasl: plain("a", "b") }, [":s CAP * LS :sasl=EXTERNAL"], "sasl-mech-unavailable"],
    [
      "904",
      { sasl: plain("a", "b") },
      [":s CAP * LS :sasl", ":s CAP * ACK :sasl", "AUTHENTICATE +", ":s 904 * :SASL authentication failed"],
      "sasl-failed",
    ],
    [
      "908",
      { sasl: plain("a", "b") },
      [":s CAP * LS :sasl", ":s CAP * ACK :sasl", ":s 908 * EXTERNAL :are available SASL mechanisms"],
      "sasl-mech-unavailable",
    ],
    ["no CAP at all, with SASL set", { sasl: plain("a", "b") }, [":s 421 * CAP :Unknown command"], "sasl-unavailable"],
    ["432 at login", {}, [":s 432 * john.smith :Erroneous nickname"], "nick-refused"],
    ["464", {}, [":soju 464 * :Authentication required"], "password-refused"],
    ["465", {}, [":s 465 * :You're banned!"], "banned"],
  ];
  for (const [name, cfg, lines, code] of fatalCases) {
    test(`fatal: ${name}`, () => expect(talk(cfg, lines).fatalCode).toBe(code));
  }

  test("a mechanism list without honk's mechanism: no AUTHENTICATE, and the fatal names both (#157)", () => {
    const { sent, events } = talk({ sasl: plain("a", "b") }, [":s CAP * LS :sasl=EXTERNAL"]);
    expect(sent.some((l) => l.startsWith("AUTHENTICATE"))).toBe(false);
    expect(events.find((e) => e.kind === "fatal")).toMatchObject({ reason: { wanted: "PLAIN", offered: ["EXTERNAL"] } });
    const ext = talk({ sasl: external() }, [":s CAP * LS :sasl", ":s CAP * ACK :sasl", ":s 908 * PLAIN :are available SASL mechanisms"]);
    expect(ext.events.find((e) => e.kind === "fatal")).toMatchObject({ reason: { wanted: "EXTERNAL", offered: ["PLAIN"] } });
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
  });

  describe("draft/pre-away (#381)", () => {
    const wanted = [...WANT, "draft/pre-away"];

    test("with the cap and an away text: AWAY just before CAP END", () => {
      const { sent, r } = talk({ wanted, away: "out for lunch" }, [":s CAP * LS :batch draft/pre-away", ":s CAP * ACK :batch draft/pre-away"]);
      expect(sent.slice(-3)).toEqual(["CAP REQ :batch draft/pre-away", "AWAY :out for lunch", "CAP END"]);
      expect(r.awaySent).toBe(true);
    });

    test("with SASL: AWAY after 903, before CAP END", () => {
      const { sent } = talk({ wanted, away: "lunch", sasl: plain("goose", "pw") }, [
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

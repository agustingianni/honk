import { describe, expect, test } from "bun:test";
import { Caps, Isupport } from "./isupport.ts";

describe("Isupport", () => {
  test("applied in order; -TOKEN deletes; \\xHH is a UTF-8 byte (#188)", () => {
    const i = new Isupport();
    i.apply(["me", "NETWORK=Caf\\xC3\\xA9\\x20Lab", "CHATHISTORY=1000", "TARGMAX=JOIN:,PRIVMSG:4", "SAFERATE", "are supported"]);
    expect(i.get("NETWORK")).toBe("Café Lab");
    expect([i.targmax("JOIN"), i.targmax("privmsg"), i.targmax("KICK"), i.chathistoryLimit, i.safeRate]).toEqual([
      Infinity,
      4,
      undefined,
      1000,
      true,
    ]);
    i.apply(["me", "-SAFERATE", "are supported"]);
    expect(i.safeRate).toBe(false);
  });

  test("CLIENTTAGDENY: * blocks every client-only tag, -tag lets one through, a name blocks one", () => {
    const allows = (value: string | null, tag: string) => {
      const i = new Isupport();
      i.apply(["me", ...(value === null ? [] : [`CLIENTTAGDENY=${value}`]), "are supported"]);
      return i.allowsClientTag(tag);
    };
    expect(allows(null, "typing")).toBe(true);
    expect(allows("", "typing")).toBe(true);
    expect(allows("*", "typing")).toBe(false);
    // UnrealIRCd in the lab: docs/research/protocol-notes/live-results.md
    expect(allows("*,-draft/typing,-typing,-draft/channel-context,-draft/reply,-reply", "typing")).toBe(true);
    expect(allows("*,-draft/typing,-typing,-draft/channel-context,-draft/reply,-reply", "draft/react")).toBe(false);
    expect(allows("draft/react,typing", "typing")).toBe(false);
    expect(allows("draft/react", "typing")).toBe(true);
  });

  test("MONITOR: a number, Infinity with no value, undefined without it", () => {
    const i = new Isupport();
    expect(i.monitorLimit).toBeUndefined();
    i.apply(["me", "MONITOR=100", "are supported"]);
    expect(i.monitorLimit).toBe(100);
    i.apply(["me", "MONITOR", "are supported"]);
    expect(i.monitorLimit).toBe(Infinity);
  });

  test("MODES: 3 without it, Infinity with no value, the number otherwise", () => {
    const i = new Isupport();
    expect(i.modesLimit).toBe(3);
    i.apply(["me", "MODES=4", "are supported"]);
    expect(i.modesLimit).toBe(4);
    i.apply(["me", "MODES", "are supported"]);
    expect(i.modesLimit).toBe(Infinity);
    i.apply(["me", "MODES=x", "are supported"]);
    expect(i.modesLimit).toBe(3);
  });

  test("names fold with CASEMAPPING, as casemapping.ts does", () => {
    const i = new Isupport();
    expect(i.fold("Nick[A]^")).toBe("nick{a}~");
    i.apply(["me", "CASEMAPPING=ascii", "x"]);
    expect(i.fold("Nick[A]^")).toBe("nick[a]^");
  });

  test("CHANLIMIT: one limit for a group of prefixes", () => {
    const i = new Isupport();
    expect(i.chanlimit("#")).toBeUndefined();
    i.apply(["me", "CHANLIMIT=#&:15,+:", "x"]);
    expect(i.chanlimit("&")).toEqual({ prefixes: "#&", limit: 15 });
    expect(i.chanlimit("+")).toEqual({ prefixes: "+", limit: Infinity });
    expect(i.chanlimit("!")).toBeUndefined();
  });

  test("STATUSMSG: @ and + when the server sends none, or deletes it", () => {
    const i = new Isupport();
    expect(i.statusmsg).toBe("@+");
    i.apply(["me", "STATUSMSG=~&@%+", "x"]);
    expect(i.statusmsg).toBe("~&@%+");
    i.apply(["me", "-STATUSMSG", "x"]);
    expect(i.statusmsg).toBe("@+");
  });

  test("CHANTYPES: # and & before 005, none when the token has no value", () => {
    const i = new Isupport();
    expect(i.chantypes).toBe("#&");
    i.apply(["me", "CHANTYPES=#", "x"]);
    expect(i.chantypes).toBe("#");
    i.apply(["me", "CHANTYPES", "x"]);
    expect(i.chantypes).toBe("");
    i.apply(["me", "-CHANTYPES", "x"]);
    expect(i.chantypes).toBe("#&");
  });
});

describe("Caps", () => {
  test("values from NEW; DEL of sts is ignored; ACK with -cap turns it off", () => {
    const c = new Caps();
    expect(c.added("sasl=PLAIN,EXTERNAL sts=duration=60 batch")).toEqual(["sasl", "sts", "batch"]);
    expect(c.offered.get("sasl")).toBe("PLAIN,EXTERNAL");
    c.acked("batch sasl");
    c.removed("sts sasl");
    expect([c.offered.get("sts"), c.has("sasl"), c.has("batch")]).toEqual(["duration=60", false, true]);
    c.acked("-batch");
    expect(c.has("batch")).toBe(false);
  });
});

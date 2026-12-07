import { describe, expect, test } from "bun:test";
import {
  isOneChannel,
  isChannelName,
  isUserSender,
  mentionsHighlight,
  mentionsNick,
  sameNick,
  statusLine,
  statusTarget,
  UNKNOWN_SENDER,
} from "./names.ts";
import { DEFAULT_CASEMAPPING, nameKey, parseCasemapping } from "./protocol/casemapping.ts";

test("only a nick counts as a person to message, not a server or a missing source", () => {
  expect(isUserSender("alice")).toBe(true);
  expect(isUserSender("[m]bob|away")).toBe(true);
  expect(isUserSender("irc.example.net")).toBe(false);
  expect(isUserSender(UNKNOWN_SENDER)).toBe(false);
  expect(isUserSender("")).toBe(false);
});

describe("nameKey", () => {
  test("rfc1459 folds A-Z and [ \\ ] ^ onto a-z and { | } ~", () => {
    expect(nameKey("#FOO[", "rfc1459")).toBe("#foo{");
    expect(nameKey("Alice^", "rfc1459")).toBe(nameKey("alice~", "rfc1459"));
    expect(nameKey("[M]Bob\\", "rfc1459")).toBe("{m}bob|");
  });

  test("rfc1459-strict folds [ \\ ] but keeps ^ and ~ apart", () => {
    expect(nameKey("#FOO[", "rfc1459-strict")).toBe("#foo{");
    expect(nameKey("Alice^", "rfc1459-strict")).toBe("alice^");
    expect(nameKey("alice~", "rfc1459-strict")).toBe("alice~");
  });

  test("ascii folds only A-Z", () => {
    expect(nameKey("#FOO[", "ascii")).toBe("#foo[");
    expect(nameKey("Alice^", "ascii")).toBe("alice^");
  });

  test("rfc8265 folds letters outside A-Z and width forms too", () => {
    expect(nameKey("Ärger", "rfc8265")).toBe(nameKey("ärger", "rfc8265"));
    expect(nameKey("ＡＢＣ", "rfc8265")).toBe("abc");
    expect(nameKey("#FOO[", "rfc8265")).toBe("#foo[");
  });

  test("the byte mappings fold no letter outside A-Z", () => {
    expect(nameKey("#CAFÉ", "rfc1459")).toBe("#cafÉ");
    expect(nameKey("#CAFÉ", "ascii")).toBe("#cafÉ");
  });
});

test("sameNick compares with the mapping it is given", () => {
  expect(sameNick("Alice^", "alice~", "rfc1459")).toBe(true);
  expect(sameNick("Alice^", "alice~", "ascii")).toBe(false);
  expect(sameNick("Alice^", "alice~", "rfc1459-strict")).toBe(false);
  expect(sameNick("bob[m]", "BOB{M}", "rfc1459-strict")).toBe(true);
  expect(sameNick(undefined, "bob", "rfc1459")).toBe(false);
});

describe("parseCasemapping", () => {
  test("reads the three mappings honk knows", () => {
    expect(parseCasemapping("ascii")).toBe("ascii");
    expect(parseCasemapping("rfc1459")).toBe("rfc1459");
    expect(parseCasemapping("rfc1459-strict")).toBe("rfc1459-strict");
  });

  test("a server that sends none gets rfc1459", () => {
    expect(parseCasemapping(undefined)).toBe("rfc1459");
    expect(parseCasemapping("")).toBe("rfc1459");
    expect(DEFAULT_CASEMAPPING).toBe("rfc1459");
  });

  test("reads the older spelling strict-rfc1459, and any case", () => {
    expect(parseCasemapping("strict-rfc1459")).toBe("rfc1459-strict");
    expect(parseCasemapping("RFC1459")).toBe("rfc1459");
    expect(parseCasemapping("Ascii")).toBe("ascii");
  });

  test("reads PRECIS as rfc8265, also under its older name rfc7613", () => {
    expect(parseCasemapping("rfc8265")).toBe("rfc8265");
    expect(parseCasemapping("rfc7613")).toBe("rfc8265");
  });

  test("an unknown mapping folds as ascii", () => {
    expect(parseCasemapping("made-up")).toBe("ascii");
  });
});

describe("mentionsNick", () => {
  test("a nick in bold or color is still a mention", () => {
    expect(mentionsNick("goose: hi", "goose", "rfc1459")).toBe(true);
    expect(mentionsNick("\x02goose\x02: hi", "goose", "rfc1459")).toBe(true);
    expect(mentionsNick("\x0304goose\x03: hi", "goose", "rfc1459")).toBe(true);
    expect(mentionsNick("\x04ff0000goose: hi", "goose", "rfc1459")).toBe(true);
  });

  test("a formatting code between a word and the nick still splits them", () => {
    expect(mentionsNick("x\x02goose\x02: hi", "goose", "rfc1459")).toBe(true);
    expect(mentionsNick("<\x02alice\x02>\x0fgoose: hi", "goose", "rfc1459")).toBe(true);
  });

  test("a nick of hex letters after a bare \\x04 is still a mention", () => {
    expect(mentionsNick("\x04decade: hi", "decade", "rfc1459")).toBe(true);
  });

  test("a nick inside a longer word is no mention", () => {
    expect(mentionsNick("gooseberry pie", "goose", "rfc1459")).toBe(false);
    expect(mentionsNick("\x0304gooseberry\x03 pie", "goose", "rfc1459")).toBe(false);
  });
});

describe("mentionsHighlight", () => {
  test("brackets, quotes and - next to a word do not hide it", () => {
    for (const text of ["try [honk]", "try `honk`", "honk-js is out", "<honk>", "\x02honk\x02!"]) {
      expect(mentionsHighlight(text, ["honk"])).toBe(true);
    }
  });

  test("a word inside a longer word, in any script, is no match", () => {
    for (const text of ["honking", "rehonk", "honk_bot", "\u00e4honk\u00f6", "honk2"]) {
      expect(mentionsHighlight(text, ["honk"])).toBe(false);
    }
  });

  test("case is ignored beyond ASCII too", () => {
    expect(mentionsHighlight("\u00c4RGER im deploy", ["\u00e4rger"])).toBe(true);
  });

  test("no words match nothing", () => {
    expect(mentionsHighlight("honk", [])).toBe(false);
  });
});

describe("isOneChannel", () => {
  test("a list such as #a,#b is not one channel", () => {
    expect(isOneChannel("#rust", "#&")).toBe(true);
    expect(isOneChannel("#a,#b", "#&")).toBe(false);
    expect(isOneChannel("+bob", "#")).toBe(false);
  });
});

describe("isChannelName", () => {
  test("a name is a channel when it starts with one of the server's CHANTYPES", () => {
    expect(isChannelName("#rust", "#&")).toBe(true);
    expect(isChannelName("&local", "#&")).toBe(true);
    expect(isChannelName("+bob", "#")).toBe(false);
    expect(isChannelName("+bob", "#&+!")).toBe(true);
  });

  test("CHANTYPES with no value: no name is a channel", () => {
    expect(isChannelName("#rust", "")).toBe(false);
  });

  test("an empty name is no channel", () => {
    expect(isChannelName("", "#&")).toBe(false);
  });
});

describe("statusTarget", () => {
  test("STATUSMSG characters before a channel name a message to some of its members", () => {
    expect(statusTarget("@#honk", "~&@%+", "#&")).toEqual({ prefix: "@", channel: "#honk" });
    expect(statusTarget("%#honk", "~&@%+", "#&")).toEqual({ prefix: "%", channel: "#honk" });
    expect(statusTarget("@+#honk", "@+", "#&")).toEqual({ prefix: "@+", channel: "#honk" });
  });

  test("with @+, only @ and + count", () => {
    expect(statusTarget("@#honk", "@+", "#&")).toEqual({ prefix: "@", channel: "#honk" });
    expect(statusTarget("+#honk", "@+", "#&")).toEqual({ prefix: "+", channel: "#honk" });
    expect(statusTarget("%#honk", "@+", "#&")).toBeUndefined();
  });

  test("a channel, a nick, or a + channel is no such target", () => {
    expect(statusTarget("#honk", "@+", "#&")).toBeUndefined();
    expect(statusTarget("goose", "@+", "#&")).toBeUndefined();
    // "+honk" is a channel whose name starts with +, not "+" and "honk".
    expect(statusTarget("+honk", "@+", "#&+!")).toBeUndefined();
    expect(statusTarget("@", "@+", "#&")).toBeUndefined();
  });

  test("a line to it goes to the channel, marked with the prefix", () => {
    expect(statusLine("@#honk", "kick the spammer", false, "@+", "#&")).toEqual({ target: "#honk", text: "[@] kick the spammer" });
    expect(statusLine("#honk", "hi", false, "@+", "#&")).toEqual({ target: "#honk", text: "hi" });
  });

  test("your own line stays in its buffer, as the Outbox shows it", () => {
    expect(statusLine("@#honk", "kick the spammer", true, "@+", "#&")).toEqual({ target: "@#honk", text: "kick the spammer" });
  });
});

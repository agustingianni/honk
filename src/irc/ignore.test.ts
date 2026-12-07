import { describe, expect, test } from "bun:test";
import { compileIgnoreList, hasMask, type IgnoreType, ignoreTypeOf, isIgnored, parseIgnoreEntry, silenceMask, withEntry, withoutMask } from "./ignore.ts";
import type { Casemapping } from "./protocol/casemapping.ts";

const ignored = (list: string[], source: string, type: IgnoreType, mapping: Casemapping = "rfc1459") =>
  isIgnored(compileIgnoreList(list, mapping), source, type, mapping);

describe("parseIgnoreEntry", () => {
  test("reads the mask and its types, in any case, once each", () => {
    expect(parseIgnoreEntry("*!*@1.2.3.4 ctcp")).toEqual({ mask: "*!*@1.2.3.4", types: ["ctcp"] });
    expect(parseIgnoreEntry("  bob  MSGS notices msgs ")).toEqual({ mask: "bob", types: ["msgs", "notices"] });
    expect(parseIgnoreEntry("spambot")).toEqual({ mask: "spambot", types: [] });
  });

  test("an unknown type or no mask says what is wrong", () => {
    expect(parseIgnoreEntry("bob shouts")).toBe('Unknown type "shouts". The types are: msgs, notices, ctcp, joins, invites.');
    expect(parseIgnoreEntry("")).toBe("An entry needs a nick or a mask.");
  });

  test("ignoreTypeOf gives the type of a line or a Log row", () => {
    expect(ignoreTypeOf("privmsg")).toBe("msgs");
    expect(ignoreTypeOf("privmsg", { command: "ACTION" })).toBe("msgs");
    expect(ignoreTypeOf("privmsg", { command: "VERSION" })).toBe("ctcp");
    expect(ignoreTypeOf("notice", { command: "VERSION" })).toBe("ctcp");
    expect(ignoreTypeOf("action")).toBe("msgs");
    expect(ignoreTypeOf("quit")).toBe("joins");
    expect(ignoreTypeOf("kick")).toBeUndefined();
  });
});

describe("isIgnored", () => {
  test("a nick hides every type of that nick's lines, and nobody else's", () => {
    for (const type of ["msgs", "notices", "ctcp", "joins", "invites"] as const) {
      expect(ignored(["spambot"], "spambot!s@spam.net", type)).toBe(true);
    }
    expect(ignored(["spambot"], "spambot2!s@spam.net", "msgs")).toBe(false);
  });

  test("types limit what an entry hides", () => {
    expect(ignored(["*!*@1.2.3.4 ctcp"], "bob!b@1.2.3.4", "ctcp")).toBe(true);
    expect(ignored(["*!*@1.2.3.4 ctcp"], "bob!b@1.2.3.4", "msgs")).toBe(false);
    expect(ignored(["*!*@1.2.3.4 ctcp"], "bob!b@5.6.7.8", "ctcp")).toBe(false);
  });

  test("* and ? match in each part of the mask", () => {
    expect(ignored(["spam*"], "spammer!x@h", "msgs")).toBe(true);
    expect(ignored(["b?b"], "bob!x@h", "msgs")).toBe(true);
    expect(ignored(["b?b"], "boob!x@h", "msgs")).toBe(false);
    expect(ignored(["*!~guest@*.example.org"], "a!~guest@x.example.org", "msgs")).toBe(true);
    expect(ignored(["*@*.example.org"], "a!b@x.example.org", "msgs")).toBe(true);
    // A dot or + in a mask is that character, not a regex.
    expect(ignored(["*!*@1.2.3.4"], "a!b@1x2x3x4", "msgs")).toBe(false);
  });

  test("names match with the server's casemapping", () => {
    expect(ignored(["Foo["], "foo{!f@h", "msgs", "rfc1459")).toBe(true);
    expect(ignored(["Foo["], "foo{!f@h", "msgs", "ascii")).toBe(false);
    expect(ignored(["Foo["], "FOO[!f@h", "msgs", "ascii")).toBe(true);
    expect(ignored(["*!*@HOST.example"], "a!b@host.EXAMPLE", "msgs")).toBe(true);
  });

  test("a sender known only by nick (a Log line) matches only a mask that allows any user and host", () => {
    expect(ignored(["spambot"], "spambot", "msgs")).toBe(true);
    expect(ignored(["spambot!*@*"], "spambot", "msgs")).toBe(true);
    expect(ignored(["*!*@1.2.3.4"], "spambot", "msgs")).toBe(false);
  });

  test("a server is never ignored", () => {
    expect(ignored(["*"], "irc.libera.chat", "notices")).toBe(false);
    expect(ignored(["*"], "bob!b@h", "notices")).toBe(true);
  });
});

describe("the list", () => {
  test("withEntry replaces an entry with the same mask, by casemapping", () => {
    expect(withEntry(["bob ctcp", "eve"], { mask: "BOB", types: [] }, "rfc1459")).toEqual(["eve", "BOB"]);
    expect(withEntry(["foo{"], { mask: "Foo[", types: ["joins", "ctcp"] }, "rfc1459")).toEqual(["Foo[ joins ctcp"]);
  });

  test("withoutMask removes the entry for a mask", () => {
    expect(withoutMask(["bob ctcp", "eve"], "Bob", "rfc1459")).toEqual(["eve"]);
    expect(withoutMask(["bob"], "alice", "rfc1459")).toEqual(["bob"]);
  });

  test("silenceMask gives the full nick!user@host", () => {
    expect(silenceMask("spambot")).toBe("spambot!*@*");
    expect(silenceMask("*@1.2.3.4")).toBe("*!*@1.2.3.4");
    expect(silenceMask("bob!~b")).toBe("bob!~b@*");
    expect(silenceMask("*!*@h")).toBe("*!*@h");
  });
});

test("hasMask finds an entry by its mask, in the server's case, with or without types", () => {
  expect(hasMask(["Bob[ ctcp", "eve"], "bob{", "rfc1459")).toBe(true);
  expect(hasMask(["eve"], "eve", "rfc1459")).toBe(true);
  // A host mask that matches bob is not an entry for "bob": /unignore bob would refuse.
  expect(hasMask(["*!*@1.2.3.4"], "bob", "rfc1459")).toBe(false);
});

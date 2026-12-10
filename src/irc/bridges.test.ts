import { describe, expect, test } from "bun:test";
import type { ChatMessage } from "../types.ts";
import { bridgeEntryNick, isBridgeBot, parseRelayed, rawLine, relayedLine } from "./bridges.ts";
import { compileIgnoreList } from "./ignore.ts";

describe("parseRelayed", () => {
  test("reads the discord-irc format", () => {
    expect(parseRelayed("<alice> morning")).toEqual({ name: "alice", text: "morning" });
  });

  test("reads the matterbridge format, with the protocol in brackets", () => {
    expect(parseRelayed("[discord] <alice> morning")).toEqual({ name: "alice", text: "morning" });
  });

  test("takes a name with spaces or dots as it is", () => {
    expect(parseRelayed("<Dave Kim> hi")).toEqual({ name: "Dave Kim", text: "hi" });
    expect(parseRelayed("<carol.21> hi")).toEqual({ name: "carol.21", text: "hi" });
  });

  test("leaves out the color codes and zero-width spaces around and inside the name", () => {
    // discord-irc's ircNickColor, and its parallelPingFix.
    expect(parseRelayed("<\x0304a\u200Blice\x03> morning")).toEqual({ name: "alice", text: "morning" });
    expect(parseRelayed("\x02[discord]\x02 <\x0312bob\x0f> moin")).toEqual({ name: "bob", text: "moin" });
  });

  test("keeps the formatting of the text itself", () => {
    expect(parseRelayed("<alice> \x02bold\x02 move")).toEqual({ name: "alice", text: "\x02bold\x02 move" });
  });

  test("the [@] before a line to a channel's ops is no protocol", () => {
    expect(parseRelayed("[@] <bob> hi")).toBeUndefined();
  });

  test("a line in no known format is not relayed", () => {
    expect(parseRelayed("alice: morning")).toBeUndefined();
    expect(parseRelayed("<alice>morning")).toBeUndefined();
    expect(parseRelayed("< > hi")).toBeUndefined();
    expect(parseRelayed("alice joined the Discord")).toBeUndefined();
  });
});

describe("isBridgeBot", () => {
  const isBot = (list: string[], source: string) => isBridgeBot(compileIgnoreList(list, "rfc1459"), source, "rfc1459");

  test("a nick in the list is a bridge bot, in any case", () => {
    expect(isBot(["d"], "D!relay@bridge.example.org")).toBe(true);
    expect(isBot(["d"], "dd!relay@bridge.example.org")).toBe(false);
  });

  test("a mask also checks the user and host of a live line", () => {
    expect(isBot(["d!*@bridge.example.org"], "d!relay@bridge.example.org")).toBe(true);
    expect(isBot(["d!*@bridge.example.org"], "d!x@evil.example.net")).toBe(false);
  });

  test("a line from the Log has only a nick: a mask with a user or host does not match it", () => {
    expect(isBot(["d!*@bridge.example.org"], "d")).toBe(false);
    expect(isBot(["d", "e!*@*"], "e")).toBe(true);
  });
});

describe("relayedLine and rawLine", () => {
  const line = (text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
    id: "1",
    timestamp: 0,
    timeFromServer: false,
    kind: "message",
    from: "d",
    text,
    ...extra,
  });

  test("a bridged message shows under the real name, and keeps the bot and the raw text", () => {
    expect(relayedLine(line("<alice> morning", { bot: true }))).toEqual(
      line("morning", { from: "alice", relay: { bot: "d", text: "<alice> morning", mark: true } }),
    );
  });

  test("an action, a notice, or a line in no known format stays as it is", () => {
    expect(relayedLine(line("<alice> waves", { kind: "action" }))).toBeUndefined();
    expect(relayedLine(line("<alice> hi", { kind: "notice" }))).toBeUndefined();
    expect(relayedLine(line("alice joined the Discord"))).toBeUndefined();
  });

  test("rawLine gives the line from the bot back, with its bot mark", () => {
    const relayed = relayedLine(line("[discord] <alice> morning", { bot: true }))!;
    expect(rawLine(relayed)).toEqual(line("[discord] <alice> morning", { bot: true }));
  });
});

test("bridgeEntryNick names the nick an entry matches in the Log", () => {
  expect(bridgeEntryNick("d")).toBe("d");
  expect(bridgeEntryNick("d!*@*")).toBe("d");
  expect(bridgeEntryNick("d!*@bridge.example.org")).toBeUndefined();
  expect(bridgeEntryNick("relay*")).toBeUndefined();
});

import { describe, expect, test } from "bun:test";
import type { ChatMessage } from "../types.ts";
import { isBridgeNick, parseRelayed, rawLine, relayedLine } from "./bridges.ts";

describe("parseRelayed", () => {
  test("reads the discord-irc format", () => {
    expect(parseRelayed("<alice> morning")).toEqual({ name: "alice", text: "morning" });
  });

  test("takes a name with spaces or dots as it is", () => {
    expect(parseRelayed("<Dave Kim> hi")).toEqual({ name: "Dave Kim", text: "hi" });
    expect(parseRelayed("<carol.21> hi")).toEqual({ name: "carol.21", text: "hi" });
  });

  test("leaves out the color that discord-irc's ircNickColor puts around the name", () => {
    expect(parseRelayed("<\x0304alice\x0f> morning")).toEqual({ name: "alice", text: "morning" });
  });

  test("keeps the formatting of the text itself", () => {
    expect(parseRelayed("<alice> \x1deasy\x1d move")).toEqual({ name: "alice", text: "\x1deasy\x1d move" });
  });

  test("a line not in the format is not relayed", () => {
    expect(parseRelayed("alice: morning")).toBeUndefined();
    expect(parseRelayed("<alice>morning")).toBeUndefined();
    expect(parseRelayed("< > hi")).toBeUndefined();
    expect(parseRelayed("[discord] <alice> hi")).toBeUndefined();
    expect(parseRelayed("alice joined the Discord")).toBeUndefined();
  });
});

test("isBridgeNick compares with the server's casemapping", () => {
  expect(isBridgeNick(["d"], "D", "rfc1459")).toBe(true);
  expect(isBridgeNick(["relay[m]"], "relay{m}", "rfc1459")).toBe(true);
  expect(isBridgeNick(["d"], "dd", "rfc1459")).toBe(false);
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

  test("a bridged message shows under the real name, with no bot mark, and keeps the bot and the raw text", () => {
    expect(relayedLine(line("<alice> morning", { bot: true }))).toEqual(
      line("morning", { from: "alice", relay: { bot: "d", text: "<alice> morning" } }),
    );
  });

  test("an action, a notice, or a line not in the format stays as it is", () => {
    expect(relayedLine(line("<alice> waves", { kind: "action" }))).toBeUndefined();
    expect(relayedLine(line("<alice> hi", { kind: "notice" }))).toBeUndefined();
    expect(relayedLine(line("alice joined the Discord"))).toBeUndefined();
  });

  test("rawLine gives the line from the bot back", () => {
    expect(rawLine(relayedLine(line("<alice> morning"))!)).toEqual(line("<alice> morning"));
  });
});

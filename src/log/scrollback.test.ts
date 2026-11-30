import { expect, test } from "bun:test";
import { storedMessages } from "./scrollback.ts";
import type { StoredLine } from "./storedLine.ts";
import { storedLine } from "../testFixtures.ts";
import { kickText, partText, quitText, selfKickText } from "../irc/eventText.ts";

test("storedMessages: Events read as they do on screen, and a Redacted line says who deleted it", () => {
  const lines: StoredLine[] = [
    { id: 1, time: 0, kind: "message", nick: "me", text: "hi", self: true, mention: false },
    { id: 2, time: 0, kind: "join", nick: "bob", text: "", self: false, mention: false },
    { id: 9, time: 0, kind: "join", nick: "me", text: "", self: true, mention: false },
    { id: 3, time: 0, kind: "part", nick: "bob", text: "bye", self: false, mention: false },
    { id: 4, time: 0, kind: "quit", nick: "carol", text: "", self: false, mention: false },
    { id: 5, time: 0, kind: "nick", nick: "dave", subject: "dave_", text: "", self: false, mention: false },
    { id: 6, time: 0, kind: "kick", nick: "op", subject: "eve", text: "spam", self: false, mention: false },
    { id: 7, time: 0, kind: "topic", nick: "op", text: "Rust talk", self: false, mention: false },
    { id: 8, time: 0, kind: "message", nick: "eve", text: "spam", self: false, mention: false, redactedBy: "op" },
  ].map((l) => ({ timeFromServer: true, ...l }));
  expect(storedMessages("#rust", lines).map((m) => [m.kind, m.from, m.text, m.isSelf])).toEqual([
    ["message", "me", "hi", true],
    ["join", undefined, "bob joined #rust", false],
    ["join", undefined, "You joined #rust", true],
    ["part", undefined, "bob left #rust (bye)", false],
    ["part", undefined, "carol quit", false],
    ["system", undefined, "dave is now known as dave_", false],
    ["error", undefined, "eve was kicked by op (spam)", false],
    ["system", undefined, "op changed the topic to: Rust talk", false],
    ["message", "eve", "[message deleted by op]", false],
  ]);
});

test("storedMessages: a join, part, or quit of someone else says who moved and how, as it does live", () => {
  const lines = (
    [
      { id: 1, kind: "join", nick: "bob", text: "" },
      { id: 2, kind: "join", nick: "me", text: "", self: true },
      { id: 3, kind: "part", nick: "bob", text: "bye" },
      { id: 4, kind: "quit", nick: "carol", text: "" },
      { id: 5, kind: "nick", nick: "dave", subject: "dave_", text: "" },
    ] as const
  ).map((l) => ({ time: 0, self: false, mention: false, timeFromServer: true, ...l }) as StoredLine);
  expect(storedMessages("#rust", lines).map((m) => m.event)).toEqual([
    { nick: "bob", move: "join" },
    undefined,
    { nick: "bob", move: "part" },
    { nick: "carol", move: "quit" },
    undefined,
  ]);
});

test("storedMessages: a kick of you (logged as a Mention) reads as it does live", () => {
  const kick = { id: 1, time: 0, kind: "kick", nick: "op", subject: "goose", text: "spam", self: false, mention: true, timeFromServer: true } as StoredLine;
  const message = storedMessages("#rust", [kick])[0]!;
  expect(message.text).toBe("op kicked you from #rust (spam)");
});

test("storedMessages: a part, quit or kick reason from the Log keeps its codes, as it does live, and only codes is no reason", () => {
  const text = "\x0304bye\x03 https://honk.example/faq\x0304now";
  const lines = [
    storedLine({ id: 1, kind: "part", nick: "bob", text }),
    storedLine({ id: 2, kind: "quit", nick: "carol", text }),
    storedLine({ id: 3, kind: "kick", nick: "op", subject: "eve", text }),
    storedLine({ id: 4, kind: "kick", nick: "op", subject: "goose", text, mention: true }),
    storedLine({ id: 5, kind: "quit", nick: "dave", text: "\x02\x02 " }),
  ];
  expect(storedMessages("#rust", lines).map((m) => m.text)).toEqual([
    partText("bob", "#rust", text),
    quitText("carol", text),
    kickText("eve", "op", text),
    selfKickText("op", "#rust", text),
    "dave quit",
  ]);
  expect(quitText("carol", text)).toBe(`carol quit (${text})`);
});

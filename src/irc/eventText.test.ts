import { expect, test } from "bun:test";
import type { ChatMessage } from "../types.ts";
import { eventMove, joinText, kickText, nickText, partText, quitText, selfJoinText } from "./eventText.ts";

const line = (kind: ChatMessage["kind"], text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id: "1",
  timestamp: new Date(),
  kind,
  text,
  ...extra,
});

test.each([
  ["a join", line("join", joinText("carol", "#rust")), { nick: "carol", move: "join" }],
  ["a part", line("part", partText("frank", "#rust")), { nick: "frank", move: "part" }],
  ["a part with a reason", line("part", partText("frank", "#rust", "see you quit")), { nick: "frank", move: "part" }],
  ["a quit", line("part", quitText("gus")), { nick: "gus", move: "quit" }],
  ["a quit with a reason", line("part", quitText("gus", "left #rust")), { nick: "gus", move: "quit" }],
])("eventMove reads %s", (_, event, expected) => {
  expect(eventMove(event)).toEqual(expected as ReturnType<typeof eventMove>);
});

test.each([
  ["your own join", line("join", selfJoinText("#rust"), { isSelf: true })],
  ["a nick change", line("system", nickText("kim", "kimberly"))],
  ["a kick", line("error", kickText("kim", "op"))],
  ["a Chat line", line("message", "carol joined #rust", { from: "carol" })],
])("eventMove gives null for %s", (_, event) => {
  expect(eventMove(event)).toBeNull();
});

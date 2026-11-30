import { expect, test } from "bun:test";
import type { ChatMessage } from "../types.ts";
import { getCompletions } from "./completion.ts";

const from = (nick: string) => ({ from: nick }) as ChatMessage;
const users = (...nicks: string[]) => nicks.map((nick) => ({ prefix: "", nick }));
/** The completions of `input` in an empty buffer where your nick is goose, with `ctx` on top. */
const complete = (input: string, ctx: Partial<Parameters<typeof getCompletions>[1]>) =>
  getCompletions(input, {
    users: [],
    messages: [],
    channels: [],
    myNick: "goose",
    casemapping: "rfc1459",
    ...ctx,
  });
const lines = (input: string, ctx: Partial<Parameters<typeof getCompletions>[1]>) =>
  complete(input, ctx).map((c) => c.line);

test("offers a nick once when the server's casemapping folds two spellings together", () => {
  const ctx = { users: users("Alice^"), messages: [from("alice~")] };
  expect(lines("al", { ...ctx, casemapping: "rfc1459" })).toEqual(["Alice^: "]);
  expect(lines("al", { ...ctx, casemapping: "ascii" })).toEqual(["alice~: ", "Alice^: "]);
});

test("leaves out your own nick as the server folds it", () => {
  expect(lines("go", { users: users("Goose^"), myNick: "goose~" })).toEqual([]);
});

test("puts nicks that start with the word first, recent speakers before the rest", () => {
  const ctx = { users: users("alan", "alice", "kalle", "bob"), messages: [from("alice")] };
  // kalle only has "al" inside it, so it comes after both prefix matches.
  expect(lines("al", ctx)).toEqual(["alice: ", "alan: ", "kalle: "]);
});

test("ranks the other matches by how well they match, as the omnibox does", () => {
  const ctx = { users: users("xaxl", "kalle") };
  // "al" next to each other in kalle beats the letters of xaxl, which have a gap between them.
  expect(lines("al", ctx)).toEqual(["kalle: ", "xaxl: "]);
});

test("marks the matched letters of each label", () => {
  const ctx = { users: users("kalle"), channels: ["#rust"] };
  expect(complete("al", ctx)).toEqual([
    { line: "kalle: ", label: "kalle", highlights: [1, 2], kind: "nick" },
  ]);
  expect(complete("/jo", ctx)[0]).toEqual({
    line: "/join ",
    label: "/join",
    highlights: [1, 2],
    kind: "command",
  });
  expect(complete("say #ru", ctx)).toEqual([
    { line: "say #rust ", label: "#rust", highlights: [0, 1, 2], kind: "channel" },
  ]);
});

test("adds a colon after a nick only at the start of the line", () => {
  const ctx = { users: users("alice") };
  expect(lines("al", ctx)).toEqual(["alice: "]);
  expect(lines("hi al", ctx)).toEqual(["hi alice "]);
});

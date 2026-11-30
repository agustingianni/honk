import { describe, expect, test } from "bun:test";
import type { ChatMessage } from "../types.ts";
import { getCompletions, MAX_KNOWN_CHANNELS } from "./completion.ts";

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

describe("channel completion", () => {
  const known = (...entries: [string, number][]) => () =>
    entries.map(([name, users]) => ({ name, users, topic: "" }));

  test("puts the channels you are in first, then the channel list, bigger ones first", () => {
    const knownChannels = known(["#rust-beginners", 98], ["#ruby", 412], ["#Rust", 1051], ["#trust", 5000]);
    expect(complete("/join #ru", { channels: ["#rust"], knownChannels })).toEqual([
      { line: "/join #rust ", label: "#rust", highlights: [0, 1, 2], kind: "channel", detail: undefined },
      // #Rust is #rust, which you are in. #trust does not start with "#ru", so it comes last.
      { line: "/join #ruby ", label: "#ruby", highlights: [0, 1, 2], kind: "channel", detail: "412" },
      { line: "/join #rust-beginners ", label: "#rust-beginners", highlights: [0, 1, 2], kind: "channel", detail: "98" },
      { line: "/join #trust ", label: "#trust", highlights: [0, 2, 3], kind: "channel", detail: "5,000" },
    ]);
  });

  test("a known channel that starts with the word beats a joined one that only matches", () => {
    const offered = complete("#ru", { channels: ["#trust-me"], knownChannels: known(["#rust", 10]) });
    expect(offered.map((c) => c.label)).toEqual(["#rust", "#trust-me"]);
  });

  test("offers a channel once when the list spells it two ways", () => {
    const offered = complete("#ru", { knownChannels: known(["#Rust", 10], ["#rust", 9]) });
    expect(offered.map((c) => c.label)).toEqual(["#Rust"]);
  });

  test("offers at most MAX_KNOWN_CHANNELS from the channel list", () => {
    const many = Array.from({ length: MAX_KNOWN_CHANNELS + 50 }, (_, i): [string, number] => [`#c${i}`, i]);
    const offered = complete("#c", { knownChannels: known(...many) });
    expect(offered).toHaveLength(MAX_KNOWN_CHANNELS);
    expect(offered[0]!.label).toBe(`#c${MAX_KNOWN_CHANNELS + 49}`);
  });

  test("reads the channel list only for a word that starts with #", () => {
    let reads = 0;
    const knownChannels = () => {
      reads++;
      return [];
    };
    complete("al", { users: users("alice"), knownChannels });
    complete("/jo", { knownChannels });
    expect(reads).toBe(0);
    complete("#a", { knownChannels });
    expect(reads).toBe(1);
  });
});

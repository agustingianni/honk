import { describe, expect, test } from "bun:test";
import type { ChatMessage } from "../types.ts";
import { getCompletions, MAX_EMOJI, MAX_KNOWN_CHANNELS, MAX_NICKS } from "./completion.ts";

const from = (nick: string) => ({ from: nick }) as ChatMessage;
const users = (...nicks: string[]) => nicks.map((nick) => ({ prefix: "", nick }));
/**
 * The completions of `input` in an empty buffer where your nick is goose, with `ctx` on
 * top, at `cursor` (the end of the input when left out).
 */
const complete = (input: string, ctx: Partial<Parameters<typeof getCompletions>[1]>, cursor?: number) =>
  getCompletions(
    input,
    {
      users: [],
      messages: [],
      channels: [],
      myNick: "goose",
      casemapping: "rfc1459",
      ...ctx,
    },
    cursor,
  );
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
    { line: "kalle: ", cursor: 7, label: "kalle", highlights: [1, 2], kind: "nick" },
  ]);
  expect(complete("/jo", ctx)[0]).toEqual({
    line: "/join ",
    cursor: 6,
    label: "/join",
    highlights: [1, 2],
    kind: "command",
  });
  expect(complete("say #ru", ctx)).toEqual([
    { line: "say #rust ", cursor: 10, label: "#rust", highlights: [0, 1, 2], kind: "channel" },
  ]);
});

test("offers at most MAX_NICKS nicks", () => {
  const many = users(...Array.from({ length: MAX_NICKS + 50 }, (_, i) => `user${i}`));
  expect(lines("u", { users: many })).toHaveLength(MAX_NICKS);
});

test("adds a colon after a nick only at the start of the line", () => {
  const ctx = { users: users("alice") };
  expect(lines("al", ctx)).toEqual(["alice: "]);
  expect(lines("hi al", ctx)).toEqual(["hi alice "]);
});

describe("the word at the cursor", () => {
  /** The completions of `marked` at its "|", each shown with a "|" where its cursor goes. */
  const at = (marked: string, ctx: Partial<Parameters<typeof getCompletions>[1]>) =>
    complete(marked.replace("|", ""), ctx, marked.indexOf("|")).map(
      (c) => `${c.line.slice(0, c.cursor)}|${c.line.slice(c.cursor)}`,
    );
  const ctx = { users: users("alice"), channels: ["#rust"] };

  test("completes the word the cursor is after, and keeps the rest of the line", () => {
    expect(at("hey al| how are you", ctx)).toEqual(["hey alice| how are you"]);
    expect(at("al| hi", ctx)).toEqual(["alice:| hi"]);
    expect(at("/jo| #rust", ctx)).toEqual(["/join| #rust"]);
  });

  test("completes the whole word when the cursor is inside it", () => {
    expect(at("hey a|l how", ctx)).toEqual(["hey alice| how"]);
  });

  test("adds a space after the match when none follows", () => {
    expect(at("say #ru|", ctx)).toEqual(["say #rust |"]);
  });

  test("completes nothing right after a space, so the word after the cursor stays", () => {
    expect(at("al |al", ctx)).toEqual([]);
    expect(at("hey |", ctx)).toEqual([]);
    expect(at("|al", ctx)).toEqual([]);
    expect(at("| al", ctx)).toEqual([]);
  });

  test("leaves out a match that would make the line longer than maxLength", () => {
    // "al_: " is 5 characters, "alice: " 7.
    expect(at("al|", { users: users("alice", "al_"), maxLength: 5 })).toEqual(["al_: |"]);
  });
});

describe("channel completion", () => {
  const known = (...entries: [string, number][]) => entries.map(([name, users]) => ({ name, users, topic: "" }));

  test("puts the channels you are in first, then the channel list, bigger ones first", () => {
    const knownChannels = known(["#rust-beginners", 98], ["#ruby", 412], ["#Rust", 1051], ["#trust", 5000]);
    expect(complete("/join #ru", { channels: ["#rust"], knownChannels })).toEqual([
      { line: "/join #rust ", cursor: 12, label: "#rust", highlights: [0, 1, 2], kind: "channel", detail: undefined },
      // #Rust is #rust, which you are in. #trust does not start with "#ru", so it comes last.
      { line: "/join #ruby ", cursor: 12, label: "#ruby", highlights: [0, 1, 2], kind: "channel", detail: "412" },
      { line: "/join #rust-beginners ", cursor: 22, label: "#rust-beginners", highlights: [0, 1, 2], kind: "channel", detail: "98" },
      { line: "/join #trust ", cursor: 13, label: "#trust", highlights: [0, 2, 3], kind: "channel", detail: "5,000" },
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
});

describe("emoji shortcodes", () => {
  test("puts the emoji in the input, the table order first", () => {
    const matches = complete("nice :thumbs", {});
    expect(matches.slice(0, 2).map((m) => m.line)).toEqual(["nice 👍 ", "nice 👎 "]);
    expect(matches[0]!.label).toBe("👍 :thumbsup:");
    expect(matches[0]!.cursor).toBe("nice 👍 ".length);
  });

  test("highlights the typed letters in the shortcode, after the emoji", () => {
    const match = complete(":heye", {}).find((m) => m.label === "😍 :heart_eyes:");
    const shown = match!.highlights.map((i) => match!.label[i]).join("");
    expect(shown).toBe("heye");
  });

  test("offers only the named emoji after a closing colon", () => {
    expect(lines(":tada:", {})).toEqual(["🎉 "]);
    // Not a whole name: matched as usual.
    expect(lines(":tad:", {})).toContain("🎉 ");
  });

  test("leaves out names that hold the letters only inside a word", () => {
    const labels = complete(":thu", {}).map((m) => m.label);
    expect(labels.slice(0, 2)).toEqual(["👍 :thumbsup:", "👎 :thumbsdown:"]);
    expect(labels).not.toContain("🪥 :toothbrush:");
    expect(labels).not.toContain("🇱🇹 :lithuania:");
  });

  test("ignores the case of the word", () => {
    expect(lines(":Fire", {})[0]).toBe("🔥 ");
    expect(lines(":TADA:", {})).toEqual(["🎉 "]);
  });

  test("offers no emoji when they are turned off, as with --ascii", () => {
    expect(lines(":fire", { emoji: false })).toEqual([]);
  });

  test("offers nothing for a lone colon or a smiley", () => {
    expect(lines(":", {})).toEqual([]);
    expect(lines(":)", {})).toEqual([]);
  });

  test("keeps the text after the word", () => {
    expect(complete(":fire now", {}, 5)[0]!.line).toBe("🔥 now");
  });

  test(`offers at most ${MAX_EMOJI}`, () => {
    // ":s" matches 319.
    expect(complete(":s", {}).length).toBe(MAX_EMOJI);
  });
});

describe("the fingerprint after /trust", () => {
  const fp = "1D:B1:6D:CD:E5:AB:D0:54:7F:7A:A8:64:8D:84:76:76:EC:53:1F:4A:C7:0B:76:CE:34:03:05:B8:2D:E5:F2:A2";

  test("completes to the certificate honk just rejected, with or without a start typed", () => {
    expect(lines("/trust ", { rejectedFingerprint: fp })).toEqual([`/trust ${fp} `]);
    expect(lines("/TRUST 1d:b", { rejectedFingerprint: fp })).toEqual([`/TRUST ${fp} `]);
  });

  test("offers nothing when honk rejected no certificate, or the word is another one", () => {
    expect(lines("/trust ", {})).toEqual([]);
    expect(lines("/trust 6C", { rejectedFingerprint: fp })).toEqual([]);
    expect(lines("/join ", { rejectedFingerprint: fp })).toEqual([]);
  });
});

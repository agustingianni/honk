import { expect, test } from "bun:test";
import { fuzzyMatch, matchLabel } from "./fuzzy.ts";

const score = (q: string, t: string) => fuzzyMatch(q, t)?.score ?? -1;
const positions = (q: string, t: string) => fuzzyMatch(q, t)?.positions;

test("every query character must appear in order", () => {
  expect(fuzzyMatch("abc", "a b c")).not.toBeNull();
  expect(fuzzyMatch("acb", "abc")).toBeNull();
  expect(fuzzyMatch("abcd", "abc")).toBeNull();
  expect(fuzzyMatch("x", "")).toBeNull();
});

test("an empty query matches everything with score 0", () => {
  expect(fuzzyMatch("", "anything")).toEqual({ score: 0, positions: [] });
});

test("case does not matter", () => {
  expect(positions("RUST", "#rust")).toEqual([1, 2, 3, 4]);
  expect(positions("rust", "#Rust")).toEqual([1, 2, 3, 4]);
});

test("a match at a word start beats one inside a word", () => {
  expect(score("re", "Server: Reconnect alpha")).toBeGreaterThan(
    score("re", "Preferences: Color Theme..."),
  );
  expect(positions("re", "Server: Reconnect alpha")).toEqual([8, 9]);
});

test("letters next to each other beat letters spread out", () => {
  expect(score("foob", "foobar")).toBeGreaterThan(score("foob", "foo-bar"));
  expect(score("tog", "View: Toggle Sidebar")).toBeGreaterThan(score("tog", "Set Topic Global"));
});

test("the best placement is found, not the first one", () => {
  // The first "a" leads to a long gap; the "ab" at the end is a tight run.
  expect(positions("ab", "a_____ab")).toEqual([6, 7]);
  // Word starts win over an earlier placement inside words.
  expect(positions("ts", "View: Toggle Sidebar")).toEqual([6, 13]);
});

test("word starts after ':' and '#' count", () => {
  expect(score("cl", "Chat: Clear Buffer")).toBeGreaterThan(score("cl", "Uncle"));
  expect(score("rust", "#rust")).toBeGreaterThan(score("rust", "trust"));
});

test("initials match across words", () => {
  const m = fuzzyMatch("tsb", "View: Toggle Sidebar");
  expect(m?.positions).toEqual([6, 13, 17]);
});

test("equal matches in different-length targets score the same, so callers break ties", () => {
  expect(score("#rust", "#rust")).toBe(score("#rust", "#rust-offtopic"));
});

test("camelCase and digits start words", () => {
  expect(positions("tn", "TokyoNight")).toEqual([0, 5]);
  expect(score("n", "TokyoNight")).toBeGreaterThan(score("n", "Tokyonight"));
  expect(score("2", "base16-2")).toBeGreaterThan(0);
});

test("a match in the label ranks above one that needs the extra text", () => {
  const alice = matchLabel("al", "alice", "alpha");
  const bob = matchLabel("al", "bob", "alpha");
  expect(alice!.score).toBeGreaterThan(bob!.score);
  expect(alice!.positions).toEqual([0, 1]);
  // The extra text is only tried when the label alone does not match.
  expect(matchLabel("alice beta", "alice", "beta")?.positions).toHaveLength(10);
  expect(matchLabel("zz", "alice", "alpha")).toBeNull();
  expect(matchLabel("beta", "alice")).toBeNull();
});

test("a name with the Turkish capital İ matches, and positions stay on its characters", () => {
  // "İ" lowercases to two units ("i" + U+0307); the match must still index the name itself.
  expect(positions("r", "#İzmir r")).toEqual([7]);
  expect(positions("m", "#İzmir")).toEqual([3]);
  expect(positions("iz", "#İzmir")).toEqual([1, 2]);
  expect(positions("İ", "#İzmir")).toEqual([1]);
  expect(positions("I", "İ")).toEqual([0]);
  expect(positions("İ", "I")).toEqual([0]);
});

test("the Greek final sigma matches sigma and capital sigma", () => {
  // "ΑΣ".toLowerCase() is "ας": the last Σ takes the final form.
  expect(positions("σ", "ΑΣ")).toEqual([1]);
  expect(positions("ς", "ΑΣ")).toEqual([1]);
  expect(positions("ς", "σ")).toEqual([0]);
});

test("case does not matter for letters of two units either", () => {
  // Deseret small and capital long I (U+10428, U+10400), next to an "İ".
  expect(positions("\u{10428}", "\u{10400}x")).toEqual([0, 1]);
  expect(positions("\u{10400}", "İ\u{10428}")).toEqual([1, 2]);
});

test("an emoji in the query matches only that whole emoji, not halves of two characters", () => {
  // "😀" is D83D DE00. "🔥" starts with D83D and the math letter "𝘀" ends with DE00.
  expect(fuzzyMatch("😀", "🔥 𝘀𝘁𝘆𝗹𝗲")).toBeNull();
  expect(fuzzyMatch("😀", "🔥 hello 𝘀")).toBeNull();
  expect(fuzzyMatch("🐀", "😀 𝐀")).toBeNull();
  expect(positions("😀", "hi 😀")).toEqual([3, 4]);
  expect(positions("a😀", "a 🔥 😀")).toEqual([0, 5, 6]);
  expect(positions("😀", "😀")).toEqual([0, 1]);
});

test("variant forms of a letter match the usual form, as Unicode case folding says", () => {
  expect(positions("s", "ſ")).toEqual([0]);
  expect(positions("µ", "μ")).toEqual([0]);
  expect(positions("θ", "ϑ")).toEqual([0]);
  expect(positions("ς", "ΑΣ")).toEqual([1]);
});

test("of the Turkish foldings only İ -> i is used, so I does not match the dotless ı", () => {
  expect(positions("iz", "#İzmir")).toEqual([1, 2]);
  expect(fuzzyMatch("I", "ı")).toBeNull();
});

test("a letter of two units counts as one letter for the word bonuses", () => {
  // The math letters "𝘀𝘁" score like "st", not like two punctuation units each.
  expect(score("𝘁", "𝘀𝘁")).toBe(score("t", "st"));
  expect(score("\u{10428}", "x\u{10400}")).toBe(score("y", "xY"));
  expect(positions("𝘁", "𝘀𝘁")).toEqual([2, 3]);
});

test("a letter typed without an accent finds it with one", () => {
  expect(positions("cafe", "#café")).toEqual([1, 2, 3, 4]);
  expect(fuzzyMatch("e", "É")).not.toBeNull();
  expect(fuzzyMatch("a", "Å")).not.toBeNull();
  expect(fuzzyMatch("sao", "#são-paulo")).not.toBeNull();
});

test("a letter typed with an accent matches only that accent, in either case", () => {
  expect(fuzzyMatch("é", "e")).toBeNull();
  expect(fuzzyMatch("é", "É")).not.toBeNull();
  expect(fuzzyMatch("caf", "#cafè")).not.toBeNull();
  expect(fuzzyMatch("cafe", "#cafè")).not.toBeNull();
  expect(fuzzyMatch("cafè", "#café")).toBeNull();
});

test("only letters that split into an ASCII letter and an accent fold", () => {
  expect(fuzzyMatch("и", "й")).toBeNull();
  expect(fuzzyMatch("o", "ø")).toBeNull();
  expect(fuzzyMatch("l", "ł")).toBeNull();
});

test("a match through an accent scores like the same match without one", () => {
  expect(score("cafe", "#café")).toBe(score("cafe", "#cafe"));
  expect(positions("cafe", "Café: Le Café")).toEqual(positions("cafe", "Cafe: Le Cafe"));
});

test("a character that only folds to a letter is not typed as one, so it finds no accents", () => {
  // The Kelvin sign folds to "k", and "ſ" (long s) to "s".
  expect(fuzzyMatch("K", "k")).not.toBeNull();
  expect(fuzzyMatch("K", "ḱ")).toBeNull();
  expect(fuzzyMatch("ſ", "š")).toBeNull();
  expect(fuzzyMatch("s", "š")).not.toBeNull();
});

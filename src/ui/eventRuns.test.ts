import { describe, expect, test } from "bun:test";
import { joinText, kickText, nickText, partText, quitText } from "../irc/eventText.ts";
import type { ChatMessage } from "../types.ts";
import { feedRows, runText } from "./eventRuns.ts";

let n = 0;
const event = (kind: "join" | "part" | "system" | "error", text: string, moved?: ChatMessage["event"]): ChatMessage => ({
  id: `e${n++}`,
  timestamp: new Date(2026, 10, 29, 14, n),
  kind,
  text,
  ...(moved && { event: moved }),
});
const joined = (nick: string) => event("join", joinText(nick, "#rust"), { nick, move: "join" });
const left = (nick: string) => event("part", partText(nick, "#rust", "bye"), { nick, move: "part" });
const quit = (nick: string) => event("part", quitText(nick, "Ping timeout"), { nick, move: "quit" });
const chat = (text: string): ChatMessage => ({ ...event("join", text), kind: "message", from: "bob" });

/** Each row as the ids it shows: one id, or the ids of a folded run joined by "+". */
function shape(
  lines: ChatMessage[],
  splitBefore = (_: number) => false,
  alone = (_: ChatMessage) => false,
): (string | undefined)[] {
  return feedRows(lines, splitBefore, alone).map((row) => (row.run ? row.run.map((l) => l.id).join("+") : row.line.id));
}

describe("feedRows", () => {
  test("folds a run of 3 or more joins, parts and quits, and keeps a shorter run", () => {
    const lines = [chat("hi"), joined("a"), left("b"), quit("c"), chat("yo"), joined("d"), joined("e"), chat("ok")];
    const [hi, a, b, c, yo, d, e, ok] = lines.map((l) => l.id);
    expect(shape(lines)).toEqual([hi, `${a}+${b}+${c}`, yo, d, e, ok]);
  });

  test.each([
    ["a Chat line", chat("hi")],
    ["a nick change", event("system", nickText("kim", "kimberly"))],
    ["a kick", event("error", kickText("kim", "op"))],
  ])("%s ends a run", (_, breaker) => {
    const lines = [joined("a"), joined("b"), joined("c"), breaker, joined("d"), joined("e"), joined("f")];
    const ids = lines.map((l) => l.id);
    expect(shape(lines)).toEqual([ids.slice(0, 3).join("+"), ids[3], ids.slice(4).join("+")]);
  });

  test("a divider above a Line in a run splits the run there", () => {
    const lines = [joined("a"), joined("b"), joined("c"), joined("d"), joined("e"), joined("f"), joined("g")];
    const ids = lines.map((l) => l.id);
    // A day divider above the 3rd Line: 2 before it stay, 5 from it fold.
    expect(shape(lines, (i) => i === 2)).toEqual([ids[0], ids[1], ids.slice(2).join("+")]);
  });

  test("a Line that must stay alone, such as a search hit, is never folded", () => {
    const lines = [joined("a"), joined("b"), joined("c"), joined("d"), joined("e"), joined("f"), joined("g")];
    const ids = lines.map((l) => l.id);
    expect(shape(lines, undefined, (l) => l.id === ids[3])).toEqual([
      ids.slice(0, 3).join("+"),
      ids[3],
      ids.slice(4).join("+"),
    ]);
  });

  test("a new Event at the end of a folded run joins that run", () => {
    const lines = [chat("hi"), joined("a"), joined("b"), joined("c")];
    const more = [...lines, quit("d")];
    expect(shape(more)).toEqual([more[0]!.id, more.slice(1).map((l) => l.id).join("+")]);
  });

  test("a mode change in a run does not end it, and shows after the folded line", () => {
    const voiced = (nick: string) => ({ ...event("system", `ChanServ sets +v ${nick}`), modeChange: true });
    const lines = [joined("a"), voiced("a"), joined("b"), voiced("b"), joined("c"), chat("hi")];
    const [a, va, b, vb, c, hi] = lines.map((l) => l.id);
    expect(shape(lines)).toEqual([`${a}+${b}+${c}`, va, vb, hi]);
    expect(feedRows(lines, () => false, () => false).map((row) => row.index)).toEqual([0, 1, 3, 5]);
  });

  test("a mode change before a run, or in a run too short to fold, stays where it is", () => {
    const voiced = (nick: string) => ({ ...event("system", `ChanServ sets +v ${nick}`), modeChange: true });
    const lines = [voiced("z"), joined("a"), voiced("a"), joined("b"), chat("hi")];
    expect(shape(lines)).toEqual(lines.map((l) => l.id));
  });

  test("each row knows the index of its first Line", () => {
    const lines = [chat("hi"), joined("a"), joined("b"), joined("c"), chat("yo")];
    expect(feedRows(lines, () => false, () => false).map((row) => row.index)).toEqual([0, 1, 4]);
  });
});

describe("runText", () => {
  test("names each kind of move once, in the order it first happens", () => {
    const run = [joined("carol"), joined("dave"), quit("frank"), joined("erin"), left("ivan")];
    expect(runText(run, 200)).toEqual({ first: "join", text: "carol, dave, erin joined  ← frank quit  ← ivan left" });
  });

  test("a nick that joins and then leaves shows once, as came and went", () => {
    const run = [joined("carol"), joined("gus"), left("gus")];
    expect(runText(run, 200).text).toBe("carol joined  · gus came and went");
  });

  test("a nick that quits and joins again shows once, as rejoined", () => {
    const run = [quit("frank"), joined("frank"), joined("carol")];
    expect(runText(run, 200)).toEqual({ first: "rejoin", text: "frank rejoined  → carol joined" });
  });

  test("a line too long keeps names of every kind and counts the rest", () => {
    const run = [
      ...["lou", "mallory", "nina", "pat", "quinn", "sam", "tess", "vic"].map(joined),
      ...["oscar", "rosa", "uma"].map(quit),
    ];
    // Full: "lou, mallory, nina, pat, quinn, sam, tess, vic joined  ← oscar, rosa, uma quit" (79 cells).
    // 58 cells.
    expect(runText(run, 60).text).toBe("lou, mallory, nina, pat +4 joined  ← oscar, rosa, uma quit");
    expect(runText(run, 30).text).toBe("lou +7 joined  ← oscar +2 quit");
    expect(runText(run, 22).text).toBe("8 joined  ← 3 quit");
  });

  test("with no room at all, the line is empty", () => {
    expect(runText([joined("a"), joined("b"), quit("c")], 0).text).toBe("");
  });
});

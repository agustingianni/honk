import { describe, expect, test } from "bun:test";
import { joinText, kickText, nickText, partText, quitText } from "../irc/eventText.ts";
import type { ChatMessage, JoinPartMode } from "../types.ts";
import { cellWidth } from "./display.ts";
import { ACTIVE_WINDOW_MS, feedRows, quietEvents, runText } from "./eventRuns.ts";
import { glyphs } from "./glyphs.ts";

let n = 0;
const event = (kind: "join" | "part" | "system" | "error", text: string, moved?: ChatMessage["event"]): ChatMessage => ({
  id: `e${n++}`,
  timestamp: new Date(2026, 10, 29, 14, n).getTime(),
  timeFromServer: false,
  kind,
  text,
  ...(moved && { event: moved }),
});
const joined = (nick: string) => event("join", joinText(nick, "#rust"), { nick, move: "join" });
const left = (nick: string) => event("part", partText(nick, "#rust", "bye"), { nick, move: "part" });
const quit = (nick: string) => event("part", quitText(nick, "Ping timeout"), { nick, move: "quit" });
const SPLIT = "netsplit irc.a <-> irc.b";
const JOIN = "netjoin irc.a <-> irc.b";
/** A quit or join Event that came in a netsplit or netjoin batch. */
const inSplit = (line: ChatMessage, split: string): ChatMessage => ({ ...line, event: { ...line.event!, split } });
const chat = (text: string): ChatMessage => ({ ...event("join", text), kind: "message", from: "bob" });
const voiced = (nick: string): ChatMessage => ({ ...event("system", `ChanServ sets +v ${nick}`), modeChange: { by: "ChanServ", args: ["+v", nick] } });

/** Each row as the ids it shows: one id, or the ids of a folded run joined by "+". */
function shape(
  lines: ChatMessage[],
  splitBefore = (_: number) => false,
  alone = (_: ChatMessage) => false,
  hide = (_: number) => false,
): (string | undefined)[] {
  return feedRows(lines, splitBefore, alone, hide).map((row) => (row.run ? row.run.map((l) => l.id).join("+") : row.line.id));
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
    const lines = [joined("a"), voiced("a"), joined("b"), voiced("b"), joined("c"), chat("hi")];
    const [a, va, b, vb, c, hi] = lines.map((l) => l.id);
    expect(shape(lines)).toEqual([`${a}+${b}+${c}`, va, vb, hi]);
    expect(feedRows(lines, () => false, () => false, () => false).map((row) => row.index)).toEqual([0, 1, 3, 5]);
  });

  test("a mode change before a run, or in a run too short to fold, stays where it is", () => {
    const lines = [voiced("z"), joined("a"), voiced("a"), joined("b"), chat("hi")];
    expect(shape(lines)).toEqual(lines.map((l) => l.id));
  });

  test("each row knows the index of its first Line", () => {
    const lines = [chat("hi"), joined("a"), joined("b"), joined("c"), chat("yo")];
    expect(feedRows(lines, () => false, () => false, () => false).map((row) => row.index)).toEqual([0, 1, 4]);
  });
});

describe("feedRows with netsplits (#177)", () => {
  test("the Events of a netsplit fold apart from plain ones before and after it", () => {
    const lines = [quit("a"), quit("b"), quit("c"), ...["d", "e", "f"].map((n) => inSplit(quit(n), SPLIT)), quit("g"), quit("h"), quit("i")];
    const ids = lines.map((l) => l.id);
    expect(shape(lines)).toEqual([ids.slice(0, 3).join("+"), ids.slice(3, 6).join("+"), ids.slice(6).join("+")]);
  });

  test("a netsplit and the netjoin right after it fold into two rows", () => {
    const lines = [...["a", "b", "c"].map((n) => inSplit(quit(n), SPLIT)), ...["a", "b", "c"].map((n) => inSplit(joined(n), JOIN))];
    const ids = lines.map((l) => l.id);
    expect(shape(lines)).toEqual([ids.slice(0, 3).join("+"), ids.slice(3).join("+")]);
  });

  test("two quits of a netsplit next to a plain one fold with neither", () => {
    const lines = [quit("a"), inSplit(quit("b"), SPLIT), inSplit(quit("c"), SPLIT)];
    expect(shape(lines)).toEqual(lines.map((l) => l.id));
  });

  test("a hidden plain quit inside a netsplit does not split it", () => {
    const lines = [inSplit(quit("a"), SPLIT), quit("x"), inSplit(quit("b"), SPLIT), inSplit(quit("c"), SPLIT)];
    const [a, , b, c] = lines.map((l) => l.id);
    expect(shape(lines, undefined, undefined, (i) => i === 1)).toEqual([`${a}+${b}+${c}`]);
  });
});

describe("feedRows with hidden Lines", () => {
  test("a hidden Line gets no row", () => {
    const lines = [chat("hi"), joined("a"), chat("yo")];
    const [hi, , yo] = lines.map((l) => l.id);
    expect(shape(lines, undefined, undefined, (i) => i === 1)).toEqual([hi, yo]);
  });

  test("a hidden Line leaves a run, and a run that drops under 3 does not fold", () => {
    const lines = [joined("a"), joined("b"), joined("c"), joined("d"), joined("e")];
    const [a, b, c, d, e] = lines.map((l) => l.id);
    // b hidden: a, c, d, e still fold.
    expect(shape(lines, undefined, undefined, (i) => i === 1)).toEqual([`${a}+${c}+${d}+${e}`]);
    // Only a and e left: each on its own row.
    expect(shape(lines, undefined, undefined, (i) => i >= 1 && i <= 3)).toEqual([a, e]);
  });

  test("a hidden Line with a divider above it keeps a row for the divider", () => {
    const lines = [chat("hi"), joined("a"), chat("yo")];
    const rows = feedRows(lines, (i) => i === 1, () => false, (i) => i === 1);
    expect(rows.map((row) => [row.line.id, row.hidden])).toEqual([
      [lines[0]!.id, undefined],
      [lines[1]!.id, true],
      [lines[2]!.id, undefined],
    ]);
  });

  test("a search hit shows even if hidden", () => {
    const lines = [chat("hi"), joined("a"), chat("yo")];
    const [hi, a, yo] = lines.map((l) => l.id);
    expect(shape(lines, undefined, (l) => l.id === a, () => true)).toEqual([a]);
    expect(shape(lines, undefined, (l) => l.id === a, (i) => i === 1)).toEqual([hi, a, yo]);
  });
});

describe("quietEvents", () => {
  const at = (minute: number) => new Date(2026, 10, 29, 14, minute).getTime();
  const said = (from: string, minute: number, kind: ChatMessage["kind"] = "message"): ChatMessage => ({
    id: `s${n++}`,
    timestamp: at(minute),
    timeFromServer: false,
    kind,
    from,
    text: "hi",
  });
  const moved = (nick: string, move: "join" | "part" | "quit", minute: number): ChatMessage => ({
    id: `m${n++}`,
    timestamp: at(minute),
    timeFromServer: false,
    kind: move === "join" ? "join" : "part",
    text: `${nick} ${move}`,
    event: { nick, move },
  });
  const hidden = (lines: ChatMessage[], mode: JoinPartMode) =>
    [...quietEvents(lines, mode, "rfc1459")].map((id) => lines.find((l) => l.id === id)!.text);

  test("smart shows the Events of people who talked within 10 minutes, before or after", () => {
    const lines = [
      said("alice", 0),
      moved("alice", "quit", 5), // talked 5 minutes before: shown
      moved("bob", "join", 10),
      said("bob", 13, "action"), // bob talks 3 minutes after joining: shown
      moved("guest", "join", 20), // never talks: hidden
      said("carol", 21, "notice"),
      moved("carol", "part", 40), // talked 19 minutes before: hidden
    ];
    expect(hidden(lines, "smart")).toEqual(["guest join", "carol part"]);
  });

  test("the window is 10 minutes, ends included", () => {
    expect(ACTIVE_WINDOW_MS).toBe(10 * 60_000);
    expect(hidden([said("dave", 0), moved("dave", "quit", 10)], "smart")).toEqual([]);
    expect(hidden([said("dave", 0), moved("dave", "quit", 11)], "smart")).toEqual(["dave quit"]);
  });

  test("nicks match with the server's casemapping", () => {
    expect(hidden([said("Dave[m]", 0), moved("dave{m}", "quit", 1)], "smart")).toEqual([]);
  });

  test("a system line from a nick is no talk", () => {
    expect(hidden([{ ...said("dave", 0), kind: "system" }, moved("dave", "quit", 1)], "smart")).toEqual(["dave quit"]);
  });

  test("all hides nothing, and none hides every Event", () => {
    const lines = [said("alice", 0), moved("alice", "quit", 1), moved("bob", "join", 2)];
    expect(hidden(lines, "all")).toEqual([]);
    expect(hidden(lines, "none")).toEqual(["alice quit", "bob join"]);
  });

  test("a Line with no Event, such as your own join or a kick, is never hidden", () => {
    const own: ChatMessage = { id: "own", timestamp: at(0), timeFromServer: false, kind: "join", text: "You joined #rust", isSelf: true };
    const kick: ChatMessage = { id: "kick", timestamp: at(0), timeFromServer: false, kind: "error", text: kickText("kim", "op") };
    expect(hidden([own, kick], "none")).toEqual([]);
  });
});

describe("runText", () => {
  const splitQuits = () => ["lou", "nina", "pat", "quinn"].map((nick) => inSplit(quit(nick), SPLIT));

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

  test("a netsplit or netjoin names its two servers (#177)", () => {
    const quits = splitQuits();
    expect(runText(quits, 200)).toEqual({ first: "quit", text: "lou, nina, pat, quinn quit (netsplit irc.a <-> irc.b)" });
    const joins = ["lou", "nina", "pat"].map((n) => inSplit(joined(n), JOIN));
    expect(runText(joins, 200)).toEqual({ first: "join", text: "lou, nina, pat joined (netjoin irc.a <-> irc.b)" });
  });

  test("a narrow netsplit line counts names before it cuts the servers (#177)", () => {
    const quits = splitQuits();
    expect(runText(quits, 40).text).toBe("lou +3 quit (netsplit irc.a <-> irc.b)");
    expect(runText(quits, 20).text).toBe("4 quit (netsplit ir…");
  });

  test("a narrow netsplit line never starts with a space and keeps its count (#391)", () => {
    const quits = splitQuits();
    const full = cellWidth(runText(quits, 200).text);
    // The first width with the whole count on the line: "4", "lou +3", or every name.
    const countFits = cellWidth(`4 quit${glyphs.ellipsis}`);
    for (let room = 1; room <= full; room++) {
      const { text } = runText(quits, room);
      const width = cellWidth(text);
      expect(width).toBeGreaterThan(0);
      expect(width).toBeLessThanOrEqual(room);
      expect(text).not.toStartWith(" ");
      if (room >= countFits) {
        expect(text).toMatch(/^(4|lou(, \w+)* \+\d|lou, nina, pat, quinn) quit/);
      }
    }
  });

  test("with no room at all, the line is empty", () => {
    expect(runText([joined("a"), joined("b"), quit("c")], 0).text).toBe("");
  });
});

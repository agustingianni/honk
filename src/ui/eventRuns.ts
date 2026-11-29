import { eventMove, type Move } from "../irc/eventText.ts";
import type { ChatMessage } from "../types.ts";
import { cellWidth, truncate } from "./display.ts";
import { glyphs } from "./glyphs.ts";

/**
 * Folding a run of joins, parts and quits into one Event line (#251), so the chat
 * stays on screen. Only the display folds: the Buffer and the Log keep every Event.
 */

/** The fewest Events in a row that fold into one line. */
export const MIN_RUN = 3;

/** One row of the feed: a Line, or a run of Events folded into one line. */
export interface FeedRow {
  /** The Line shown, or the first Event of the run. */
  line: ChatMessage;
  /** The index of `line` in the Buffer's Lines. */
  index: number;
  /** The Events of a folded run, in order. */
  run?: ChatMessage[];
}

/**
 * The rows that show `lines`. A run is MIN_RUN or more join, part and quit Events in a
 * row. A divider above a Line (`splitBefore` of its index) splits a run there, and a
 * Line that is `alone` (a search hit) is never folded.
 */
export function feedRows(
  lines: readonly ChatMessage[],
  splitBefore: (index: number) => boolean,
  alone: (line: ChatMessage) => boolean,
): FeedRow[] {
  const rows: FeedRow[] = [];
  const folds = (line: ChatMessage) => eventMove(line) !== null && !alone(line);
  let i = 0;
  while (i < lines.length) {
    let end = i;
    while (end < lines.length && folds(lines[end]!) && (end === i || !splitBefore(end))) end++;
    if (end - i >= MIN_RUN) {
      rows.push({ line: lines[i]!, index: i, run: lines.slice(i, end) });
      i = end;
    } else {
      rows.push({ line: lines[i]!, index: i });
      i++;
    }
  }
  return rows;
}

/** The row that shows the Line `id`: its own, or the folded run it is in. */
export function rowWith(rows: readonly FeedRow[], id: string): FeedRow | undefined {
  return rows.find((row) => row.line.id === id || row.run?.some((line) => line.id === id));
}

/** What a nick did over a whole run. */
export type RunMove = Move | "rejoin" | "came and went";

const LABELS: Record<RunMove, string> = {
  join: "joined",
  part: "left",
  quit: "quit",
  rejoin: "rejoined",
  "came and went": "came and went",
};

/** The glyph before each kind of move: in, out, or both. */
export function runGlyph(move: RunMove): string {
  return move === "join" || move === "rejoin" ? glyphs.join : move === "came and went" ? glyphs.system : glyphs.part;
}

/**
 * The folded line of `run`, at most `room` cells, such as
 * "carol, dave joined  ← frank quit  · gus came and went". Each nick shows once, under
 * what it did over the run: a nick that joined and then left "came and went", and one
 * that left and joined again "rejoined". Kinds go in the order they first happen.
 * `first` is the kind of the first group: the row shows its glyph in the label column,
 * so the text leaves it out. Too long, each kind keeps its first names and counts the
 * rest ("lou, nina +6 joined"), taking names off the longest list first, so every kind
 * stays on the line.
 */
export function runText(run: readonly ChatMessage[], room: number): { first: RunMove; text: string } {
  const firstMove = new Map<string, Move>();
  const lastMove = new Map<string, Move>();
  for (const line of run) {
    const m = eventMove(line);
    if (!m) continue;
    if (!firstMove.has(m.nick)) firstMove.set(m.nick, m.move);
    lastMove.set(m.nick, m.move);
  }
  const groups = new Map<RunMove, string[]>();
  for (const [nick, first] of firstMove) {
    const last = lastMove.get(nick)!;
    const move: RunMove =
      first === "join" && last !== "join" ? "came and went" : first !== "join" && last === "join" ? "rejoin" : last;
    groups.set(move, [...(groups.get(move) ?? []), nick]);
  }
  const kinds = [...groups.entries()].map(([move, nicks]) => ({ move, nicks, shown: nicks.length }));
  const render = () =>
    kinds
      .map(({ move, nicks, shown }, i) => {
        const glyph = i === 0 ? "" : `${runGlyph(move)} `;
        const names = shown === 0 ? `${nicks.length}` : nicks.slice(0, shown).join(", ");
        const more = shown > 0 && shown < nicks.length ? ` +${nicks.length - shown}` : "";
        return `${glyph}${names}${more} ${LABELS[move]}`;
      })
      .join("  ");
  let text = render();
  while (cellWidth(text) > room) {
    // The longest list gives up a name; on a tie, the later kind does.
    let longest = kinds[0]!;
    for (const kind of kinds) if (kind.shown >= longest.shown) longest = kind;
    if (longest.shown === 0) return { first: kinds[0]!.move, text: truncate(text, room) };
    longest.shown--;
    text = render();
  }
  return { first: kinds[0]!.move, text };
}

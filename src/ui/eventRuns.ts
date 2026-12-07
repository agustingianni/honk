import { type Casemapping, nameKey } from "../irc/protocol/casemapping.ts";
import { isTalkKind } from "../irc/readMarker.ts";
import type { ChatMessage, JoinPartMode, Move } from "../types.ts";
import { cellWidth, truncate } from "./display.ts";
import { glyphs } from "./glyphs.ts";

/**
 * Folding a run of joins, parts and quits into one Event line (#251), so the chat
 * stays on screen. Only the display folds: the Buffer and the Log keep every Event.
 */

/** The fewest Events in a row that fold into one line. */
export const MIN_RUN = 3;

/** How close to an Event someone must have talked for "smart" to show it. */
export const ACTIVE_WINDOW_MS = 10 * 60_000;

/**
 * The ids of the Events that the "joinPart" config key hides (#33). "smart" works like
 * WeeChat's smart filter: an Event shows only if that nick sent a message, an action or
 * a notice within ACTIVE_WINDOW_MS before or after it, so someone who joins and then
 * talks keeps their join line. Your own join and kicks are no Events: they always show.
 *
 *   join guest, join robin, robin: hi  ->  hides "guest joined"
 */
export function quietEvents(
  lines: readonly ChatMessage[],
  mode: JoinPartMode,
  casemapping: Casemapping,
): ReadonlySet<string> {
  if (mode === "all") return new Set();
  const events = lines.filter((line) => line.event);
  if (mode === "none") return new Set(events.map((line) => line.id));
  // Lines are in time order: a pass forward finds the last talk of each nick before an
  // Event, and a pass back the first talk after it.
  const near = new Set<string>();
  const pass = (order: readonly ChatMessage[]) => {
    const lastTalk = new Map<string, number>();
    for (const line of order) {
      const at = line.timestamp;
      if (line.event) {
        const talk = lastTalk.get(nameKey(line.event.nick, casemapping));
        if (talk !== undefined && Math.abs(at - talk) <= ACTIVE_WINDOW_MS) near.add(line.id);
      } else if (line.from && isTalkKind(line.kind)) {
        lastTalk.set(nameKey(line.from, casemapping), at);
      }
    }
  };
  pass(lines);
  pass([...lines].reverse());
  return new Set(events.filter((line) => !near.has(line.id)).map((line) => line.id));
}

/** One row of the feed: a Line, or a run of Events folded into one line. */
export interface FeedRow {
  /** The Line shown, or the first Event of the run. */
  line: ChatMessage;
  /** The index of `line` in the Buffer's Lines. */
  index: number;
  /** The Events of a folded run, in order. */
  run?: ChatMessage[];
  /** A hidden Line with a divider above it: only the divider shows. */
  hidden?: true;
}

/**
 * The rows that show `lines`. A run is MIN_RUN or more join, part and quit Events in a
 * row. A divider above a Line (`splitBefore` of its index) splits a run there, and a
 * Line that is `alone` (a search hit) is never folded. A Line that `hide` names gets
 * no row and does not end a run, unless it is `alone`. With a divider above it, its row
 * is `hidden`, so the divider keeps its place.
 *
 * A mode change inside a run, such as the +v a channel gives each nick that joins,
 * does not end it: it shows on its own row, right after the folded line.
 *
 *   join a, +v a, join b, +v b, join c  ->  "a, b, c joined", "+v a", "+v b"
 */
export function feedRows(
  lines: readonly ChatMessage[],
  splitBefore: (index: number) => boolean,
  alone: (line: ChatMessage) => boolean,
  hide: (index: number) => boolean,
): FeedRow[] {
  const rows: FeedRow[] = [];
  const hidden = (index: number) => hide(index) && !alone(lines[index]!);
  const folds = (line: ChatMessage) => line.event !== undefined && !alone(line);
  const passes = (line: ChatMessage) => line.modeChange !== undefined && !alone(line);
  let i = 0;
  while (i < lines.length) {
    if (hidden(i)) {
      if (splitBefore(i)) rows.push({ line: lines[i]!, index: i, hidden: true });
      i++;
      continue;
    }
    // Most Lines start no run: they cost no arrays.
    if (!folds(lines[i]!)) {
      rows.push({ line: lines[i]!, index: i });
      i++;
      continue;
    }
    const run: ChatMessage[] = [];
    const after: FeedRow[] = [];
    const split = lines[i]!.event!.split;
    let end = i;
    for (; end < lines.length && (end === i || !splitBefore(end)); end++) {
      const line = lines[end]!;
      if (hidden(end)) continue;
      // Only Events of one netsplit or netjoin fold together, and plain ones apart (#177).
      if (folds(line) && line.event!.split === split) run.push(line);
      else if (passes(line)) after.push({ line, index: end });
      else break;
    }
    if (run.length >= MIN_RUN) {
      rows.push({ line: lines[i]!, index: i, run }, ...after);
      i = end;
    } else {
      rows.push({ line: lines[i]!, index: i });
      i++;
    }
  }
  return rows;
}

/**
 * The index in `rows` of the row that shows the Line `id` of `lines`: its own, or the
 * folded run it is in. A Line that has no row, because "joinPart" hides it, gets the
 * next row shown. -1 if there is none.
 */
export function rowIndexWith(rows: readonly FeedRow[], lines: readonly ChatMessage[], id: string): number {
  const at = rows.findIndex((row) => row.line.id === id || row.run?.some((line) => line.id === id));
  if (at !== -1) return at;
  const line = lines.findIndex((line) => line.id === id);
  return line === -1 ? -1 : firstRowAfter(rows, line);
}

/** The index in `rows` of the first row that shows a Line after index `line`, or -1. */
export function firstRowAfter(rows: readonly FeedRow[], line: number): number {
  return rows.findIndex((row) => row.index > line);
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
 * The nicks of `run` by what each did over the whole run, kinds in the order they
 * first happen. A nick that joined and then left "came and went", and one that left
 * and joined again "rejoined".
 */
function byMove(run: readonly ChatMessage[]): Map<RunMove, string[]> {
  const moves = new Map<string, { first: Move; last: Move }>();
  for (const { event } of run) {
    if (!event) continue;
    const seen = moves.get(event.nick);
    if (seen) seen.last = event.move;
    else moves.set(event.nick, { first: event.move, last: event.move });
  }
  const groups = new Map<RunMove, string[]>();
  for (const [nick, { first, last }] of moves) {
    const came = first === "join";
    const stayed = last === "join";
    const move: RunMove = came && !stayed ? "came and went" : !came && stayed ? "rejoin" : last;
    groups.set(move, [...(groups.get(move) ?? []), nick]);
  }
  return groups;
}

/** ends[k]: the cells of the first k of `nicks`, with ", " between them. */
function nameEnds(nicks: readonly string[]): number[] {
  const ends = [0];
  nicks.forEach((nick, k) => ends.push(ends[k]! + cellWidth(nick) + (k > 0 ? 2 : 0)));
  return ends;
}

/**
 * The folded line of `run`, at most `room` cells, such as
 * "carol, dave joined  ← frank quit  · gus came and went". Each nick shows once.
 * A run of a netsplit or netjoin ends with it, as in "a, b +298 quit (netsplit irc.a <-> irc.b)".
 * `first` is the kind of the first group: the row shows its glyph in the label column,
 * so the text leaves it out. Too long, each kind keeps its first names and counts the
 * rest ("lou, nina +6 joined"), taking names off the longest list first, so every kind
 * stays on the line.
 */
export function runText(run: readonly ChatMessage[], room: number): { first: RunMove; text: string } {
  const split = run[0]?.event?.split;
  // The names give up room first, so the servers stay on the line.
  const tail = split ? ` (${split})` : "";
  const { first, text } = movesText(run, room - cellWidth(tail));
  return { first, text: truncate(text + tail, room) };
}

/** The moves of `run` in `room` cells, or with no name left ("8 joined") when that is too long. */
function movesText(run: readonly ChatMessage[], room: number): { first: RunMove; text: string } {
  const kinds = [...byMove(run)].map(([move, nicks], i) => ({
    move,
    nicks,
    shown: nicks.length,
    // The glyph and its space, then " joined".
    fixed: (i === 0 ? 0 : cellWidth(runGlyph(move)) + 1) + 1 + cellWidth(LABELS[move]),
    ends: nameEnds(nicks),
  }));
  type Kind = (typeof kinds)[number];
  const digits = (n: number) => String(n).length;
  // "lou, nina +6" or, with no name left, "8".
  const namesWidth = ({ nicks, shown, ends }: Kind) =>
    shown === 0 ? digits(nicks.length) : ends[shown]! + (shown < nicks.length ? 2 + digits(nicks.length - shown) : 0);
  const render = () =>
    kinds
      .map(({ move, nicks, shown }, i) => {
        const glyph = i === 0 ? "" : `${runGlyph(move)} `;
        const names = shown === 0 ? `${nicks.length}` : nicks.slice(0, shown).join(", ");
        const more = shown > 0 && shown < nicks.length ? ` +${nicks.length - shown}` : "";
        return `${glyph}${names}${more} ${LABELS[move]}`;
      })
      .join("  ");
  let width = kinds.reduce((sum, kind) => sum + kind.fixed + namesWidth(kind), 2 * (kinds.length - 1));
  while (width > room) {
    // The longest list gives up a name; on a tie, the later kind does.
    let longest = kinds[0]!;
    for (const kind of kinds) if (kind.shown >= longest.shown) longest = kind;
    if (longest.shown === 0) break;
    width -= namesWidth(longest);
    longest.shown--;
    width += namesWidth(longest);
  }
  return { first: kinds[0]!.move, text: render() };
}

/**
 * Fuzzy matching for the omnibox, scored the way fzf scores (its "v2" algorithm, see
 * junegunn/fzf src/algo/algo.go). Every query character must appear in the target, in
 * order. A match scores higher when its characters start words and sit next to each
 * other, and lower for the characters skipped between them:
 *
 *   "re" in "Server: Reconnect alpha"  -> R starts a word:        high score
 *   "re" in "Preferences: Color..."    -> r is inside a word:     lower score
 *   "tgsb" in "View: Toggle Sidebar"   -> letters spread out:     matches, ranks low
 *
 * The best way to place the query is found by dynamic programming over all placements,
 * so "ab" in "a_____ab" uses the "ab" at the end, not the first "a".
 */

import { SIMPLE_CASE_FOLDING } from "./caseFolding.ts";

export interface FuzzyMatch {
  score: number;
  /** The UTF-16 indexes in the target of the characters that matched, in order. */
  positions: number[];
}

// fzf's numbers. A matched character is worth 16; a word start adds up to 10, which is
// about what an 8-character gap costs, so a match far away can't win by a boundary alone.
const SCORE_MATCH = 16;
const SCORE_GAP_START = -3;
const SCORE_GAP_EXTENSION = -1;
const BONUS_BOUNDARY = SCORE_MATCH / 2;
const BONUS_BOUNDARY_WHITE = BONUS_BOUNDARY + 2;
const BONUS_BOUNDARY_DELIMITER = BONUS_BOUNDARY + 1;
const BONUS_NON_WORD = SCORE_MATCH / 2;
const BONUS_CAMEL_123 = BONUS_BOUNDARY + SCORE_GAP_EXTENSION;
const BONUS_CONSECUTIVE = -(SCORE_GAP_START + SCORE_GAP_EXTENSION);
const BONUS_FIRST_CHAR_MULTIPLIER = 2;

const enum CharClass {
  White,
  NonWord,
  Delimiter,
  Lower,
  Upper,
  Letter,
  Number,
}

const DELIMITERS = "/,:;|";
const LOWER = /\p{Ll}/u;
const UPPER = /\p{Lu}/u;
const NUMBER = /\p{N}/u;
const LETTER = /\p{L}/u;
const WHITE = /\s/;

/**
 * As fzf's charClassOfNonAscii: a letter without case ("日") is a word character too. The
 * classes come from the Unicode version of the JS engine, which may be older than the
 * fold table's: a letter newer than the engine folds right but counts as NonWord.
 */
function classOf(ch: string): CharClass {
  if (LOWER.test(ch)) return CharClass.Lower;
  if (UPPER.test(ch)) return CharClass.Upper;
  if (NUMBER.test(ch)) return CharClass.Number;
  if (LETTER.test(ch)) return CharClass.Letter;
  if (WHITE.test(ch)) return CharClass.White;
  if (DELIMITERS.includes(ch)) return CharClass.Delimiter;
  return CharClass.NonWord;
}

const ASCII_CLASS = Uint8Array.from({ length: 0x80 }, (_, c) => classOf(String.fromCharCode(c)));

function charClass(c: number): CharClass {
  return c < 0x80 ? (ASCII_CLASS[c]! as CharClass) : classOf(String.fromCodePoint(c));
}

/** The bonus for a character, given the class of the one before it. */
function bonusFor(prev: CharClass, cur: CharClass): number {
  if (cur > CharClass.NonWord) {
    if (prev === CharClass.White) return BONUS_BOUNDARY_WHITE;
    if (prev === CharClass.Delimiter) return BONUS_BOUNDARY_DELIMITER;
    if (prev === CharClass.NonWord) return BONUS_BOUNDARY;
  }
  if (
    (prev === CharClass.Lower && cur === CharClass.Upper) ||
    (prev !== CharClass.Number && cur === CharClass.Number)
  ) {
    return BONUS_CAMEL_123;
  }
  if (cur === CharClass.NonWord || cur === CharClass.Delimiter) return BONUS_NON_WORD;
  if (cur === CharClass.White) return BONUS_BOUNDARY_WHITE;
  return 0;
}

// Simple case folding: each character folds to one character, so "ſ" matches "s", "µ"
// matches "μ", "ς" matches "σ" and "İ" matches "i" (see scripts/fetch-case-folding.ts).
const FOLD = new Map<number, number>();
for (let i = 0; i < SIMPLE_CASE_FOLDING.length; i += 2) {
  FOLD.set(SIMPLE_CASE_FOLDING[i]!, SIMPLE_CASE_FOLDING[i + 1]!);
}

function fold(c: number): number {
  if (c < 0x80) return c >= 0x41 && c <= 0x5a ? c + 0x20 : c;
  return FOLD.get(c) ?? c;
}

// Accent folding: a letter whose NFD form starts with an ASCII letter folds to that
// letter, so "é" (e + U+0301) and "Å" (A + U+030A) fold to "e" and "a". Letters with no
// such form ("ø", "ł", "ß") and other scripts ("й" is "и" + U+0306) stay as they are.
// Every such letter is in Latin-1 Supplement and Latin Extended-A and B (U+00C0 to
// U+024F), in Latin Extended Additional (U+1E00 to U+1EFF), or is the Kelvin or Angstrom
// sign, so other characters (emoji, CJK, Greek) skip it. BASE caches each result, by
// baseSlot; 0 is not computed yet.
const LATIN_START = 0xc0;
const LATIN_END = 0x24f;
const ADDITIONAL_START = 0x1e00;
const ADDITIONAL_END = 0x1eff;
const KELVIN_SIGN = 0x212a;
const ANGSTROM_SIGN = 0x212b;
const ADDITIONAL_SLOT = LATIN_END - LATIN_START + 1;
const SIGN_SLOT = ADDITIONAL_SLOT + ADDITIONAL_END - ADDITIONAL_START + 1;
const BASE = new Int32Array(SIGN_SLOT + 2);

/** The slot of `c` in BASE, or -1 if it cannot fold its accent. */
function baseSlot(c: number): number {
  if (c < LATIN_START) return -1;
  if (c <= LATIN_END) return c - LATIN_START;
  if (c >= ADDITIONAL_START && c <= ADDITIONAL_END) return ADDITIONAL_SLOT + c - ADDITIONAL_START;
  if (c === KELVIN_SIGN || c === ANGSTROM_SIGN) return SIGN_SLOT + c - KELVIN_SIGN;
  return -1;
}

/** The accent folded form of `c`, given its slot in BASE. */
function accentBase(c: number, slot: number): number {
  let b = BASE[slot]!;
  if (b === 0) {
    const first = fold(String.fromCodePoint(c).normalize("NFD").charCodeAt(0));
    b = isAsciiLetter(first) ? first : fold(c);
    BASE[slot] = b;
  }
  return b;
}

/**
 * Whether the target character `c` matches the folded query character `want`, which
 * finds accented forms when it was typed as a `plain` letter.
 */
function matches(c: number, want: number, plain: boolean): boolean {
  if (fold(c) === want) return true;
  const slot = plain ? baseSlot(c) : -1;
  return slot !== -1 && accentBase(c, slot) === want;
}

/**
 * Where the folded query `q` can first start in `target`, with accents, or -1 if `target`
 * does not hold it in order. `known` is a start found without accents, or -1: then the
 * query is known to fit, and only an earlier start for its first character is looked for.
 */
function firstMatch(q: readonly number[], notPlain: readonly number[] | null, target: string, known: number): number {
  let first = -1;
  let matched = 0;
  let plain = isPlain(q, 0, notPlain);
  for (let u = 0, j = 0; u < target.length; j++) {
    if (j === known) return known;
    const c = codePointAt(target, u);
    if (matches(c, q[matched]!, plain)) {
      if (matched === 0) {
        if (known !== -1) return j;
        first = j;
      }
      if (++matched === q.length) return first;
      plain = isPlain(q, matched, notPlain);
    }
    u += width(c);
  }
  return -1;
}

/** Whether a folded character is an ASCII letter. */
function isAsciiLetter(c: number): boolean {
  return c >= 0x61 && c <= 0x7a;
}

/**
 * Whether query character `i` was typed as an ASCII letter: one that finds its accented
 * forms. The Kelvin sign, "ſ" and "İ" fold to "k", "s" and "i" but were not typed as
 * plain letters; `notPlain` lists where they are, and is null without them.
 */
function isPlain(q: readonly number[], i: number, notPlain: readonly number[] | null): boolean {
  return isAsciiLetter(q[i]!) && (notPlain === null || !notPlain.includes(i));
}

/**
 * The code point at unit `u` of `s`. ASCII, the common case, needs only charCodeAt. A lone
 * surrogate is a character of its own.
 */
function codePointAt(s: string, u: number): number {
  const c = s.charCodeAt(u);
  return c < 0xd800 || c > 0xdbff ? c : s.codePointAt(u)!;
}

/** How many UTF-16 units the code point `c` takes. */
function width(c: number): number {
  return c > 0xffff ? 2 : 1;
}

/**
 * How well `query` matches `target`, ignoring case, or null if it doesn't. An empty
 * query matches everything with score 0.
 *
 * A letter typed without an accent also matches its accented forms ("cafe" finds
 * "#café"); one typed with an accent matches only itself ("é" finds "É", not "e"), as
 * fzf and nucleo do.
 *
 * Both are compared as code points, so a character of two UTF-16 units (an emoji, the
 * math letter "𝘀") matches only as a whole. Positions are UTF-16 indexes into `target`:
 * both units of such a character are listed, so "a😀" in "a 🔥 😀" is [0, 5, 6].
 */
export function fuzzyMatch(query: string, target: string): FuzzyMatch | null {
  const q: number[] = [];
  let notPlain: number[] | null = null;
  // Whether some query character was typed as an ASCII letter: without one, accents
  // change nothing.
  let anyPlain = false;
  for (let u = 0; u < query.length; ) {
    const c = codePointAt(query, u);
    const f = fold(c);
    if (isAsciiLetter(f)) {
      if (c >= 0x80) (notPlain ??= []).push(q.length);
      else anyPlain = true;
    }
    q.push(f);
    u += width(c);
  }
  const n = q.length;
  if (n === 0) return { score: 0, positions: [] };
  if (n > target.length) return null;

  // Quick reject, and the first place the query can start, before anything is allocated.
  // This loop is the hottest code in the omnibox, so it ignores accents and only notes
  // a character that may have one; firstMatch then decides with accents. Checking accents
  // here, in one loop, measured about 10% slower over the omnibox's items. The
  // `c >= LATIN_START` test first keeps ASCII to one comparison.
  let first = -1;
  let matched = 0;
  let accented = false;
  for (let u = 0, j = 0; u < target.length; j++) {
    const c = codePointAt(target, u);
    if (c >= LATIN_START && baseSlot(c) !== -1) accented = true;
    if (fold(c) === q[matched]) {
      if (matched === 0) first = j;
      if (++matched === n) break;
    }
    u += width(c);
  }
  if (matched < n) first = -1;
  if (accented && anyPlain) first = firstMatch(q, notPlain, target, first);
  if (first === -1) return null;

  // The target as folded code points, the bonus of each, and the unit each starts at.
  // tBase is the target accent folded, made only when it has a letter that may fold.
  const t = new Int32Array(target.length);
  let tBase: Int32Array | null = null;
  const start = new Int32Array(target.length + 1);
  const bonus = new Int32Array(target.length);
  let m = 0;
  let prev = CharClass.White;
  for (let u = 0; u < target.length; m++) {
    const c = codePointAt(target, u);
    const cls = charClass(c);
    t[m] = fold(c);
    const slot = baseSlot(c);
    if (slot !== -1 && anyPlain && !tBase) {
      tBase = new Int32Array(target.length);
      tBase.set(t.subarray(0, m));
    }
    if (tBase) tBase[m] = slot === -1 ? t[m]! : accentBase(c, slot);
    bonus[m] = bonusFor(prev, cls);
    start[m] = u;
    prev = cls;
    u += width(c);
  }
  start[m] = target.length;

  // score[i][j]: the best score with query[i] matched at target[j] (or -Infinity).
  // runBonus[i][j]: the bonus that a run ending there passes on to the next character.
  // from[i][j]: where query[i - 1] matched on that best path.
  const NONE = Number.NEGATIVE_INFINITY;
  const score: Float64Array[] = [];
  const runBonus: Float64Array[] = [];
  const from: Int32Array[] = [];
  for (let i = 0; i < n; i++) {
    const row = new Float64Array(m).fill(NONE);
    const runs = new Float64Array(m);
    const back = new Int32Array(m).fill(-1);
    const prevRow = i > 0 ? score[i - 1]! : null;
    const prevRuns = i > 0 ? runBonus[i - 1]! : null;
    // The best score of a match of query[i - 1] before j - 1, with the gap up to j paid.
    let gapBest = NONE;
    let gapFrom = -1;
    const ti = tBase && isPlain(q, i, notPlain) ? tBase : t;
    for (let j = first + i; j < m; j++) {
      if (prevRow && j >= 2) {
        // Extend every open gap by one character, or open a new one after j - 2.
        const extended = gapBest + SCORE_GAP_EXTENSION;
        const opened = prevRow[j - 2]! + SCORE_GAP_START;
        if (opened >= extended) {
          gapBest = opened;
          gapFrom = j - 2;
        } else {
          gapBest = extended;
        }
      }
      if (ti[j] !== q[i]) continue;
      const b = bonus[j]!;
      if (i === 0) {
        row[j] = SCORE_MATCH + b * BONUS_FIRST_CHAR_MULTIPLIER;
        runs[j] = b;
        continue;
      }
      // Right after the previous character: a run keeps the bonus of its first character,
      // unless this one starts a stronger word boundary.
      let best = NONE;
      if (prevRow![j - 1]! !== NONE && j >= 1) {
        const carried = prevRuns![j - 1]!;
        const runStart = b >= BONUS_BOUNDARY && b > carried ? b : carried;
        best = prevRow![j - 1]! + SCORE_MATCH + Math.max(b, runStart, BONUS_CONSECUTIVE);
        row[j] = best;
        runs[j] = runStart;
        back[j] = j - 1;
      }
      // After a gap: a new run starts here.
      if (gapBest !== NONE) {
        const withGap = gapBest + SCORE_MATCH + b;
        if (withGap > best) {
          row[j] = withGap;
          runs[j] = b;
          back[j] = gapFrom;
        }
      }
    }
    score.push(row);
    runBonus.push(runs);
    from.push(back);
  }

  // The best end, then walk back to find each character's place.
  const last = score[n - 1]!;
  let end = -1;
  for (let j = 0; j < m; j++) {
    if (last[j]! !== NONE && (end === -1 || last[j]! > last[end]!)) end = j;
  }
  if (end === -1) return null;
  // Every unit of each matched character, last first.
  const positions: number[] = [];
  for (let i = n - 1, j = end; i >= 0; i--) {
    for (let u = start[j + 1]! - 1; u >= start[j]!; u--) positions.push(u);
    j = from[i]![j]!;
  }
  return { score: last[end]!, positions: positions.reverse() };
}

/** Added to a match found in the label alone, so it ranks above any that needs the extra text. */
const LABEL_MATCH = 100_000;

/**
 * Matches `query` in the label, as in VS Code's Quick Open: a match there ranks above any
 * match that needs `extra` (a server name, a description). Only when the label alone does
 * not match is the query tried on "label extra", so "alice beta" still finds alice on beta.
 * Positions count from the start of the label either way.
 *
 *   "al" on ("alice", "alpha") -> a label match: ranks first
 *   "al" on ("bob", "alpha")   -> needs the server name: ranks after
 */
export function matchLabel(query: string, label: string, extra?: string): FuzzyMatch | null {
  const inLabel = fuzzyMatch(query, label);
  if (inLabel) return { score: inLabel.score + LABEL_MATCH, positions: inLabel.positions };
  return extra ? fuzzyMatch(query, `${label} ${extra}`) : null;
}

/**
 * The items that match `query` (see matchLabel), best first. Equal scores go by
 * `tiebreak`, then keep the list order. An empty query keeps every item, in list order.
 */
export function rankMatches<T>(
  query: string,
  items: readonly T[],
  text: (item: T) => readonly [label: string, extra?: string],
  tiebreak: (a: T, b: T) => number = () => 0,
): { item: T; match: FuzzyMatch }[] {
  const found: { item: T; match: FuzzyMatch }[] = [];
  for (const item of items) {
    const match = matchLabel(query, ...text(item));
    if (match) found.push({ item, match });
  }
  if (!query) return found;
  // Array.prototype.sort is stable, so the list order breaks the last ties.
  return found.sort((a, b) => b.match.score - a.match.score || tiebreak(a.item, b.item));
}

/** A tiebreak for rankMatches: the shorter text first, as fzf does ("#rust" before "#rust-dev"). */
export function shorterFirst<T>(text: (item: T) => string): (a: T, b: T) => number {
  return (a, b) => text(a).length - text(b).length;
}

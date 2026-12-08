import { EMOJI_SHORTCODES } from "./emojiData.ts";
import { POPULAR_EMOJI } from "./emojiPopular.ts";

/** Each shortcode, without its colons, and its emoji: "thumbsup" -> "\u{1f44d}". */
export const EMOJI: ReadonlyMap<string, string> = new Map(EMOJI_SHORTCODES);

/**
 * The shortcode `word` names whole, with both colons, in lowercase: ":Tada:" -> "tada".
 * Undefined for any other word: ":tad", ":nope:". Tab puts such a word's emoji in at once.
 */
export function wholeShortcode(word: string): string | undefined {
  if (word.length < 3 || !word.startsWith(":") || !word.endsWith(":")) return undefined;
  const name = word.slice(1, -1).toLowerCase();
  return EMOJI.has(name) ? name : undefined;
}

/** The rank of each emoji in POPULAR_EMOJI, by the emoji: "+1" and "thumbsup" share one. */
const POPULARITY = new Map(POPULAR_EMOJI.map((name, rank) => [EMOJI.get(name), rank] as const));

/** True for the characters between the words of a shortcode: "heart_eyes", "t-rex". */
const isSeparator = (c: string | undefined) => c === "_" || c === "-";

/** A shortcode that matched, and the indexes in it of the letters that matched. */
export interface EmojiMatch {
  name: string;
  positions: number[];
}

/**
 * Where `query` matches `name` at the start of its parts, the words between "_" or "-"
 * ("t-rex"). The query is cut into pieces, and each piece must start a part, in order.
 * Parts may be skipped. An "_" or "-" in the query only ends a piece. Returns the
 * matched indexes, or null:
 *
 *   "hee"   in "heart_eyes"  -> [0, 1, 6]      ("he" + "e")
 *   "heart" in "heartpulse"  -> [0, 1, 2, 3, 4]
 *   "thu"   in "toothbrush"  -> null           ("th" is inside a word)
 *
 * The longest piece is tried first, so the highlight covers whole words when it can.
 */
export function matchWordStarts(query: string, name: string): number[] | null {
  const starts = [0];
  for (let i = 0; i < name.length; i++) if (isSeparator(name[i])) starts.push(i + 1);

  const from = (q: number, part: number): number[] | null => {
    while (isSeparator(query[q])) q++;
    if (q === query.length) return [];
    for (let p = part; p < starts.length; p++) {
      const start = starts[p]!;
      let length = 0;
      while (q + length < query.length && query[q + length] === name[start + length] && !isSeparator(name[start + length])) {
        length++;
      }
      for (let take = length; take > 0; take--) {
        const rest = from(q + take, p + 1);
        if (rest) return [...Array.from({ length: take }, (_, i) => start + i), ...rest];
      }
    }
    return null;
  };
  return from(0, 0);
}

/**
 * The shortcodes `query` matches (see matchWordStarts), best first: those that start
 * with it, then the rest. In each group the most used emoji come first (see
 * POPULAR_EMOJI), and the others keep the order of the table, which is Unicode's: faces
 * and hands first, flags last. The case of the query does not matter, since all
 * shortcodes are lowercase. An emoji with several names shows once, by its best one:
 * "+1" and "thumbsup" are both 👍.
 *
 *   "fir" -> fire, firefighter, fire_engine, ...
 *   "ok"  -> ok_hand, ok_person, ...      (the exact name "ok" is a rare one, 🆗, and comes later)
 */
export function searchEmoji(query: string): EmojiMatch[] {
  const q = query.toLowerCase();
  // Separators only end pieces (see matchWordStarts): with nothing else, all would match.
  if ([...q].every(isSeparator)) return [];
  const prefix: EmojiMatch[] = [];
  const rest: EmojiMatch[] = [];
  for (const name of EMOJI.keys()) {
    if (name.startsWith(q)) {
      prefix.push({ name, positions: Array.from({ length: q.length }, (_, i) => i) });
      continue;
    }
    const positions = matchWordStarts(q, name);
    if (positions) rest.push({ name, positions });
  }
  const rank = (m: EmojiMatch) => POPULARITY.get(EMOJI.get(m.name)) ?? POPULAR_EMOJI.length;
  // A stable sort, so the others keep the table order of EMOJI.keys().
  const byUse = (a: EmojiMatch, b: EmojiMatch) => rank(a) - rank(b);
  const seen = new Set<string>();
  return [...prefix.sort(byUse), ...rest.sort(byUse)].filter((m) => {
    const emoji = EMOJI.get(m.name)!;
    if (seen.has(emoji)) return false;
    seen.add(emoji);
    return true;
  });
}

import { EMOJI_SHORTCODES } from "./emojiData.ts";

/** Each shortcode, without its colons, and its emoji: "thumbsup" -> "\u{1f44d}". */
export const EMOJI: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (let i = 0; i < EMOJI_SHORTCODES.length; i += 2) map.set(EMOJI_SHORTCODES[i]!, EMOJI_SHORTCODES[i + 1]!);
  return map;
})();

/** A shortcode that matched, and the indexes in it of the letters that matched. */
export interface EmojiMatch {
  name: string;
  positions: number[];
}

/**
 * Where `query` matches `name` at the start of its parts, the words between "_". The
 * query is cut into pieces, and each piece must start a part, in order. Parts may be
 * skipped. An "_" in the query only ends a piece. Returns the matched indexes, or null:
 *
 *   "hee"   in "heart_eyes"  -> [0, 1, 6]      ("he" + "e")
 *   "heart" in "heartpulse"  -> [0, 1, 2, 3, 4]
 *   "thu"   in "toothbrush"  -> null           ("th" is inside a word)
 *
 * The longest piece is tried first, so the highlight covers whole words when it can.
 */
export function matchWordStarts(query: string, name: string): number[] | null {
  const starts = [0];
  for (let i = 0; i < name.length; i++) if (name[i] === "_") starts.push(i + 1);

  const from = (q: number, part: number): number[] | null => {
    while (query[q] === "_") q++;
    if (q === query.length) return [];
    for (let p = part; p < starts.length; p++) {
      const start = starts[p]!;
      let length = 0;
      while (q + length < query.length && query[q + length] === name[start + length] && name[start + length] !== "_") {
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
 * with the query, then the rest, shorter names first in each, then by name. The case of
 * the query does not matter, since all shortcodes are lowercase.
 */
export function searchEmoji(query: string): EmojiMatch[] {
  const q = query.toLowerCase();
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
  const order = (a: EmojiMatch, b: EmojiMatch) => a.name.length - b.name.length || a.name.localeCompare(b.name);
  return [...prefix.sort(order), ...rest.sort(order)];
}

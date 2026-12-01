/**
 * Fitting outgoing text into 512-byte lines: PRIVMSG and NOTICE splitting (#162) and
 * JOIN packing (#164). The server relays a line with our prefix in front, so the
 * budget for text is what is left of 512 bytes after
 * ":nick!user@host PRIVMSG #chan :" and "\r\n". On Libera the relayed line was exactly
 * 512 bytes.
 */

import { InvalidLineError } from "./message.ts";

/** UTF-8 bytes of `s`, without encoding it. */
export const byteLength = (s: string): number => Buffer.byteLength(s, "utf8");
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The longest line honk sends, without tags and without "\r\n". */
export const MAX_SEND_BYTES = 510;

export interface SelfPrefix {
  readonly nick: string;
  /** As others see it: "~goose" when ident is not verified. */
  readonly user: string;
  /** As others see it (a cloak), learned from our own JOIN echo, 396 or CHGHOST. */
  readonly host: string;
}

/** Bytes left for text after ":nick!user@host CMD target :" and "\r\n". Tags do not count. */
export function textBudget(me: SelfPrefix, command: string, target: string, lineLen = 512): number {
  return lineLen - byteLength(`:${me.nick}!${me.user}@${me.host} ${command} ${target} :`) - 2;
}

/**
 * Splits text into parts of at most `budget` bytes, on grapheme boundaries. A part ends
 * after the last space that fits. The space stays at the end of the part, so
 * `parts.join("") === text`, which draft/multiline-concat needs too. With no space, a
 * part ends at the last whole grapheme. A single grapheme bigger than the budget
 * (zalgo) is cut by code point.
 *
 *   splitText("aaa bbb ccc", 8) -> ["aaa bbb ", "ccc"]
 */
export function splitText(text: string, budget: number): string[] {
  if (budget <= 0) throw new RangeError(`no room for text (budget ${budget})`);
  if (byteLength(text) <= budget) return [text];
  const parts: string[] = [];
  let cur = "";
  let curBytes = 0;
  let cut = -1; // the index in cur just after its last space
  for (const { segment } of graphemes.segment(text)) {
    const n = byteLength(segment);
    while (curBytes + n > budget && cur !== "") {
      const at = cut > 0 ? cut : cur.length;
      parts.push(cur.slice(0, at));
      cur = cur.slice(at);
      curBytes = byteLength(cur);
      cut = cur.lastIndexOf(" ") + 1;
    }
    if (n > budget) {
      for (const cp of segment) {
        const b = byteLength(cp);
        if (curBytes + b > budget) {
          parts.push(cur);
          cur = "";
          curBytes = 0;
        }
        cur += cp;
        curBytes += b;
      }
      cut = -1;
      continue;
    }
    cur += segment;
    curBytes += n;
    if (segment === " ") cut = cur.length;
  }
  if (cur !== "") parts.push(cur);
  return parts;
}

/**
 * The longest start of `text` that fits in `budget` bytes, ending on a grapheme
 * boundary. For a reason or a topic, which can't be split over several lines.
 *
 *   cutText("👍🏽👍🏽👍🏽", 20) -> "👍🏽👍🏽"   (8 bytes each)
 */
export function cutText(text: string, budget: number): string {
  if (byteLength(text) <= budget) return text;
  let out = "";
  let bytes = 0;
  for (const { segment } of graphemes.segment(text)) {
    bytes += byteLength(segment);
    if (bytes > budget) break;
    out += segment;
  }
  return out;
}

/**
 * /me: each part wrapped in "\x01ACTION ...\x01" (9 bytes). senpai loses the wrapper
 * after the first part; honk wraps every part.
 */
export function splitAction(text: string, budget: number): string[] {
  return splitText(text, budget - 9).map((p) => `\x01ACTION ${p}\x01`);
}

export interface ChannelJoin {
  readonly name: string;
  readonly key?: string;
}

/**
 * Packs channels into JOIN lines of at most `maxBytes` (without "\r\n") and at most
 * `targmax` channels each. Keyed channels go first, because keys match channels by
 * position:
 *
 *   packJoin([{ name: "#a" }, { name: "#b", key: "k" }]) -> ["JOIN #b,#a k"]
 *
 * With one long line, ergo refuses it all (417), InspIRCd cuts it and joins a wrong
 * channel name, and Solanum stops at its CHANLIMIT.
 */
/** What can't be in a JOIN's channel name or key: "JOIN #a,#b k1,k2" is split on these. */
const BREAKS_JOIN = /[ ,\r\n\0]/;

/** False when the channel's name or key would split the JOIN line, or add a command to it. */
export function fitsJoin(c: ChannelJoin): boolean {
  return !BREAKS_JOIN.test(c.name) && (c.key === undefined || !BREAKS_JOIN.test(c.key));
}

export function packJoin(
  channels: readonly ChannelJoin[],
  o: { maxBytes?: number; targmax?: number } = {},
): string[] {
  const bad = channels.find((c) => !fitsJoin(c));
  if (bad) throw new InvalidLineError(`JOIN of ${JSON.stringify(bad.name)}: a name or key with a space, comma or line break`);
  const max = o.maxBytes ?? MAX_SEND_BYTES;
  const targmax = o.targmax ?? Infinity;
  const ordered = [...channels.filter((c) => c.key !== undefined), ...channels.filter((c) => c.key === undefined)];
  const lines: string[] = [];
  let names: string[] = [];
  let keys: string[] = [];
  const format = (n: string[], k: string[]) => `JOIN ${n.join(",")}${k.length ? " " + k.join(",") : ""}`;
  const flush = () => {
    if (names.length) lines.push(format(names, keys));
    names = [];
    keys = [];
  };
  for (const c of ordered) {
    const nextKeys = c.key !== undefined ? [...keys, c.key] : keys;
    if (names.length > 0 && (names.length >= targmax || byteLength(format([...names, c.name], nextKeys)) > max)) {
      flush();
    }
    names.push(c.name);
    if (c.key !== undefined) keys.push(c.key);
  }
  flush();
  return lines;
}

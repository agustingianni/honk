import { NICK_CHAR } from "../irc/names.ts";

/** A nick or a channel name in a line of chat, from `start` up to (not including) `end`. */
export interface NameInText {
  kind: "nick" | "channel";
  /** For a nick, as the user list spells it, which may differ from the text ("BOB" is bob). */
  name: string;
  start: number;
  end: number;
}

/** A channel name ends at a space or a comma (RFC 2812). */
const CHANNEL_END = /[\s,]/;
/** Characters that may come before a channel name, as in "(#rust)". */
const OPENERS = "([\"'<";
/** Characters that end a sentence after a channel name, as in "join #rust." (and "'s", as in "#rust's"). */
const CLOSERS = ".,;:!?)]}\"'>";
/** Nick characters that also wrap a nick, as in "[bob]" or "{bob}". */
const NICK_OPENERS = "[{";
const NICK_CLOSERS = "]}";

/**
 * The nick or channel name at `index` in `text`, if there is one.
 *
 * A channel name is a word that starts with "#", such as "#rust" or "##linux",
 * without the punctuation around it. Only "#": the other prefixes IRC allows
 * start ordinary words in chat ("+1", "!help", "&"). "#1" is not one either: a
 * number after "#" is more often an issue number than a channel.
 *
 * A nick is a run of nick characters that `findNick` knows, so "bob" in
 * "bob: hi", "@bob" and "[bob]" counts when bob is in the channel, and "hello"
 * does not. `findNick` returns the nick as the user list spells it.
 */
export function nameAt(
  text: string,
  index: number,
  findNick: (word: string) => string | undefined,
): NameInText | undefined {
  if (index < 0 || index >= text.length) return undefined;
  let start = index;
  let end = index;
  while (start > 0 && !CHANNEL_END.test(text[start - 1]!)) start--;
  while (end < text.length && !CHANNEL_END.test(text[end]!)) end++;
  let name: NameInText | undefined;
  if (isChannelWord(text, start, end)) {
    name = channelIn(text, start, end);
  } else {
    if (!NICK_CHAR.test(text[index]!)) return undefined;
    start = index;
    end = index;
    while (start > 0 && NICK_CHAR.test(text[start - 1]!)) start--;
    while (end < text.length && NICK_CHAR.test(text[end]!)) end++;
    name = nickIn(text, start, end, findNick);
  }
  return name && index >= name.start && index < name.end ? name : undefined;
}

/**
 * Every nick and channel name in `text`, in order, as `nameAt` finds them. It looks
 * at each word and each run of nick characters once, so a long word costs little.
 *
 *   namesIn("alice: join #rust", findNick)  -> alice (nick), #rust (channel)
 */
export function namesIn(text: string, findNick: (word: string) => string | undefined): NameInText[] {
  const out: NameInText[] = [];
  let start = 0;
  while (start < text.length) {
    if (CHANNEL_END.test(text[start]!)) {
      start++;
      continue;
    }
    let end = start;
    while (end < text.length && !CHANNEL_END.test(text[end]!)) end++;
    if (isChannelWord(text, start, end)) {
      const channel = channelIn(text, start, end);
      if (channel) out.push(channel);
    } else {
      // A nick character is never a space or a comma, so each run stays inside the word.
      for (let at = start; at < end; ) {
        if (!NICK_CHAR.test(text[at]!)) {
          at++;
          continue;
        }
        let runEnd = at;
        while (runEnd < end && NICK_CHAR.test(text[runEnd]!)) runEnd++;
        const nick = nickIn(text, at, runEnd, findNick);
        if (nick) out.push(nick);
        at = runEnd;
      }
    }
    start = end;
  }
  return out;
}

/** Whether the word from `start` to `end` is a channel name, after its OPENERS: "(#rust)" is. */
function isChannelWord(text: string, start: number, end: number): boolean {
  while (start < end && OPENERS.includes(text[start]!)) start++;
  return text[start] === "#";
}

/** The channel name in a word that isChannelWord, without the punctuation around it. */
function channelIn(text: string, start: number, end: number): NameInText | undefined {
  while (OPENERS.includes(text[start]!)) start++;
  while (end > start && CLOSERS.includes(text[end - 1]!)) end--;
  if (text.slice(end - 2, end) === "'s" && end - 2 > start) end -= 2;
  const name = text.slice(start, end);
  if (/^#+\d*$/.test(name)) return undefined;
  return { kind: "channel", name, start, end };
}

/** The nick that the run of nick characters from `start` to `end` is, if `findNick` knows it. */
function nickIn(
  text: string,
  start: number,
  end: number,
  findNick: (word: string) => string | undefined,
): NameInText | undefined {
  const nick = findNick(text.slice(start, end));
  if (nick !== undefined) return { kind: "nick", name: nick, start, end };
  // "[" and "{" can start a nick, so "[bob]" is one run: try it without them.
  while (start < end && NICK_OPENERS.includes(text[start]!)) start++;
  while (end > start && NICK_CLOSERS.includes(text[end - 1]!)) end--;
  const inner = start < end ? findNick(text.slice(start, end)) : undefined;
  return inner === undefined ? undefined : { kind: "nick", name: inner, start, end };
}

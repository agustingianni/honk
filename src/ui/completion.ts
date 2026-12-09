import { SLASH_COMMANDS } from "../irc/commands.ts";
import { type Casemapping, nameKey } from "../irc/protocol/casemapping.ts";
import type { ChannelEntry } from "../irc/channelList.ts";
import type { ChatMessage, NickEntry } from "../types.ts";
import { MAX_CHANNEL_ROWS } from "./channelSearch.ts";
import { EMOJI, searchEmoji, wholeShortcode } from "./emoji.ts";
import { fuzzyMatch } from "./fuzzy.ts";

interface CompletionContext {
  users: NickEntry[];
  messages: ChatMessage[];
  /** The channels you are in on this server. */
  channels: string[];
  /**
   * The server's channel list (see channelList.ts), for a word that starts with "#". Its
   * channels come after the ones you are in.
   */
  knownChannels?: readonly ChannelEntry[];
  myNick: string;
  /** The server's casemapping. Nicks it sees as one are offered once. See nameKey. */
  casemapping: Casemapping;
  /** False when ":" words do not complete to emoji: with --ascii (see glyphs.emoji). */
  emoji?: boolean;
  /**
   * The longest line the input holds. A match that makes the line longer is left out:
   * the input would cut the line, and in its middle the cut takes your text.
   */
  maxLength?: number;
  /** The certificate honk just rejected on this server, which "/trust " completes to (ServerState.rejectedFingerprint). */
  rejectedFingerprint?: string;
}

/** One match for the word at the cursor, as it goes in the input and as the list shows it. */
export interface Completion {
  /** The whole input line with the match put in: "alice: ", "/join ". */
  line: string;
  /** Where the cursor goes in `line`, as a UTF-16 index: right after the match. */
  cursor: number;
  /** The match as the list shows it: "alice", "/join", "#rust". */
  label: string;
  /** The UTF-16 indexes in `label` of the characters the typed word matched. */
  highlights: number[];
  kind: "command" | "channel" | "nick" | "emoji" | "fingerprint";
  /** Shown muted on the right of the list: a channel's user count. */
  detail?: string;
}

/** At most this many channels from the channel list are offered, as in the picker. */
export const MAX_KNOWN_CHANNELS = MAX_CHANNEL_ROWS;

/** At most this many emoji are offered: ":s" matches hundreds. */
export const MAX_EMOJI = 200;

/** At most this many nicks are offered: a big channel matches thousands with one letter. */
export const MAX_NICKS = 200;

interface Ranked {
  name: string;
  positions: number[];
}

/** Orders candidates that rank the same. */
type Tiebreak = (a: string, b: string) => number;

const byName: Tiebreak = (a, b) => a.localeCompare(b);

const NO_CHANNELS: readonly ChannelEntry[] = [];

/**
 * The candidates that match `query`, best first, in two tiers:
 *
 *  - `prefix`: those that start with the query ("al" -> "alice"), by `tiebreak`.
 *  - `rest`: the other fuzzy matches ("al" -> "kalle", "xanadu_l"), by fzf score
 *    (see fuzzy.ts), then by `tiebreak`.
 *
 * Case and accents are ignored, as in the omnibox.
 */
function rankTiers(query: string, candidates: Iterable<string>, tiebreak: Tiebreak = byName): Tiers {
  const byTiebreak = (a: Ranked, b: Ranked) => tiebreak(a.name, b.name);
  const prefix: Ranked[] = [];
  const rest: { ranked: Ranked; score: number }[] = [];
  for (const name of candidates) {
    const match = fuzzyMatch(query, name);
    if (!match) continue;
    const ranked = { name, positions: match.positions };
    // A prefix match covers the first characters of the name, one after the other.
    if (match.positions.every((p, i) => p === i)) prefix.push(ranked);
    else rest.push({ ranked, score: match.score });
  }

  prefix.sort(byTiebreak);
  rest.sort((a, b) => b.score - a.score || byTiebreak(a.ranked, b.ranked));
  return { prefix, rest: rest.map((r) => r.ranked) };
}

/** The candidates that match `query`, best first: the prefix tier, then the rest. */
function rankCandidates(query: string, candidates: Iterable<string>, tiebreak?: Tiebreak): Ranked[] {
  const { prefix, rest } = rankTiers(query, candidates, tiebreak);
  return [...prefix, ...rest];
}

/**
 * A channel list made ready for completion, built once per list: each name once as the
 * server folds it (the first spelling wins), with its user count and folded name. It
 * also keeps the last search, because the list filters again on every typed letter.
 */
interface KnownIndex {
  readonly casemapping: Casemapping;
  /** By channel name. */
  readonly channels: ReadonlyMap<string, { readonly users: number; readonly key: string }>;
  last?: { query: string; tiers: Tiers };
}

type Tiers = { prefix: Ranked[]; rest: Ranked[] };

/** One index per list, freed with it. A new LIST makes a new list, and a new index. */
const knownIndexes = new WeakMap<readonly ChannelEntry[], KnownIndex>();

function knownIndexFor(list: readonly ChannelEntry[], casemapping: Casemapping): KnownIndex {
  const cached = knownIndexes.get(list);
  if (cached?.casemapping === casemapping) return cached;
  const channels = new Map<string, { users: number; key: string }>();
  const seen = new Set<string>();
  for (const entry of list) {
    const key = nameKey(entry.name, casemapping);
    if (seen.has(key)) continue;
    seen.add(key);
    channels.set(entry.name, { users: entry.users, key });
  }
  const index = { casemapping, channels };
  knownIndexes.set(list, index);
  return index;
}

/**
 * The channels of the list that match `query`, ranked, bigger channels first as in the
 * channel picker. A query that only adds letters to the last one searches only the last
 * matches: every name that matches "#rus" also matched "#ru".
 */
function searchKnown(index: KnownIndex, query: string): Tiers {
  const last = index.last;
  if (last?.query === query) return last.tiers;
  const candidates =
    last && query.startsWith(last.query)
      ? [...last.tiers.prefix, ...last.tiers.rest].map((r) => r.name)
      : index.channels.keys();
  const users = (name: string) => index.channels.get(name)!.users;
  const byUsers: Tiebreak = (a, b) => users(b) - users(a) || byName(a, b);
  const tiers = rankTiers(query, candidates, byUsers);
  index.last = { query, tiers };
  return tiers;
}

/**
 * Splits `input` around the word the cursor is in or at the end of, the one Tab
 * completes. `cursor` is a UTF-16 index. The word goes on to the next space, as in zsh.
 * With nothing typed before the cursor, there is no word, so Tab leaves the next one be:
 *
 *   "hey al how", cursor 6 -> { before: "hey ", word: "al", after: " how" }
 *   "hey al",     cursor 5 -> { before: "hey ", word: "al", after: "" }
 *   "hey there",  cursor 4 -> { before: "hey ", word: "", after: "there" }
 */
export function wordAt(input: string, cursor: number): { before: string; word: string; after: string } {
  const start = input.lastIndexOf(" ", cursor - 1) + 1;
  if (start >= cursor) return { before: input.slice(0, cursor), word: "", after: input.slice(cursor) };
  const space = input.indexOf(" ", cursor);
  const end = space < 0 ? input.length : space;
  return { before: input.slice(0, start), word: input.slice(start, end), after: input.slice(end) };
}

/**
 * The matches for the word at `cursor` in `input` (see wordAt), best first. Each one
 * carries the whole new input line, ready to go in the input, and where its cursor goes.
 */
export function getCompletions(
  input: string,
  ctx: CompletionContext,
  cursor = input.length,
): Completion[] {
  const room = ctx.maxLength ?? Number.POSITIVE_INFINITY;
  return allCompletions(input, ctx, cursor).filter((match) => match.line.length <= room);
}

/** getCompletions, before the matches too long for the input are left out. */
function allCompletions(input: string, ctx: CompletionContext, cursor: number): Completion[] {
  const { before, word: token, after } = wordAt(input, cursor);
  /** The line with `text` in place of the word, and a space after it unless one follows. */
  const put = (text: string) => {
    const head = `${before}${text}${after.startsWith(" ") ? "" : " "}`;
    return { line: head + after, cursor: head.length };
  };

  // 0. "/trust " -> "/trust 1D:B1:...": the fingerprint is too long to type, and the
  //    error that shows it may wrap it. Also with no word yet.
  const fp = ctx.rejectedFingerprint;
  if (fp && /^\/trust $/i.test(before) && fp.startsWith(token.toUpperCase())) {
    return [{ ...put(fp), label: fp, highlights: [...token].map((_, i) => i), kind: "fingerprint" }];
  }
  if (!token) return [];

  // 1. Slash command at start of line
  if (before === "" && token.startsWith("/")) {
    const matches = rankCandidates(token.slice(1), SLASH_COMMANDS.map((c) => c.name));
    return matches.map(({ name, positions }) => ({
      ...put(`/${name}`),
      label: `/${name}`,
      // The label starts with "/", so the name's positions move by one.
      highlights: positions.map((p) => p + 1),
      kind: "command",
    }));
  }

  // 2. Channel name (#...): the ones you are in, and the rest of the channel list.
  if (token.startsWith("#")) {
    const index = knownIndexFor(ctx.knownChannels ?? NO_CHANNELS, ctx.casemapping);
    const joinedKeys = new Set(ctx.channels.map((name) => nameKey(name, ctx.casemapping)));
    const channel = ({ name, positions }: Ranked): Completion => ({
      ...put(name),
      label: name,
      highlights: positions,
      kind: "channel",
      detail: index.channels.get(name)?.users.toLocaleString("en-US"),
    });
    const joined = rankTiers(token, ctx.channels);
    const known = searchKnown(index, token);
    const notJoined = (r: Ranked) => !joinedKeys.has(index.channels.get(r.name)!.key);
    const knownPrefix = known.prefix.filter(notJoined).slice(0, MAX_KNOWN_CHANNELS);
    const knownRest = known.rest.filter(notJoined).slice(0, MAX_KNOWN_CHANNELS - knownPrefix.length);
    // A channel that starts with the word beats one that only matches it fuzzily, even
    // one you are in: "#ru" -> "#rust" (known) before "#trust-me" (joined).
    return [...joined.prefix, ...knownPrefix, ...joined.rest, ...knownRest].map(channel);
  }

  // 3. Emoji shortcode (:thu), matched at the start of its words (see searchEmoji).
  //    A closing colon means the whole name: ":tada:" offers 🎉 only.
  if (token.startsWith(":") && ctx.emoji !== false) {
    const whole = wholeShortcode(token);
    const query = token.slice(1).replace(/:$/, "");
    if (!query) return [];
    const matches = whole
      ? [{ name: whole, positions: [...whole].map((_, i) => i) }]
      : searchEmoji(query).slice(0, MAX_EMOJI);
    return matches.map(({ name, positions }) => {
      const emoji = EMOJI.get(name)!;
      // "👍 :thumbsup:": the name's positions move by the emoji, a space and a colon.
      const shift = emoji.length + 2;
      return {
        ...put(emoji),
        label: `${emoji} :${name}:`,
        highlights: positions.map((p) => p + shift),
        kind: "emoji",
      };
    });
  }

  // 4. Nick completion (channel users + recent speakers, excluding self)
  const key = (nick: string) => nameKey(nick, ctx.casemapping);
  const myKey = key(ctx.myNick);
  const recentOrder = new Map<string, number>();
  let rank = 0;
  for (let i = ctx.messages.length - 1; i >= 0; i--) {
    const from = ctx.messages[i]!.from;
    if (!from) continue;
    const k = key(from);
    if (k === myKey || recentOrder.has(k)) continue;
    recentOrder.set(k, rank++);
  }

  const nickMap = new Map<string, string>();
  for (const u of ctx.users) {
    const k = key(u.nick);
    if (k !== myKey) nickMap.set(k, u.nick);
  }
  for (let i = ctx.messages.length - 1; i >= 0; i--) {
    const from = ctx.messages[i]!.from;
    if (!from) continue;
    const k = key(from);
    if (k !== myKey && !nickMap.has(k)) {
      nickMap.set(k, from);
    }
  }

  // Ranks by the nick as offered, so the sort does not fold names again.
  const rankOf = new Map<string, number>();
  for (const [k, nick] of nickMap) {
    const rank = recentOrder.get(k);
    if (rank !== undefined) rankOf.set(nick, rank);
  }
  const recency = (nick: string) => rankOf.get(nick) ?? Number.POSITIVE_INFINITY;
  // Recent speakers first, then by name.
  const byRecency: Tiebreak = (a, b) => recency(a) - recency(b) || byName(a, b);
  const matches = rankCandidates(token, nickMap.values(), byRecency).slice(0, MAX_NICKS);
  // A colon after a nick at the start of the line: "alice: hi".
  const colon = before === "" ? ":" : "";
  return matches.map(({ name, positions }) => ({
    ...put(`${name}${colon}`),
    label: name,
    highlights: positions,
    kind: "nick",
  }));
}

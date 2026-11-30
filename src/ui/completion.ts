import { SLASH_COMMANDS } from "../irc/commands.ts";
import { type Casemapping, nameKey } from "../irc/names.ts";
import type { ChannelEntry } from "../irc/channelList.ts";
import type { ChatMessage, NickEntry } from "../types.ts";
import { MAX_CHANNEL_ROWS } from "./channelSearch.ts";
import { fuzzyMatch } from "./fuzzy.ts";

interface CompletionContext {
  users: NickEntry[];
  messages: ChatMessage[];
  /** The channels you are in on this server. */
  channels: string[];
  /**
   * The server's channel list (see channelList.ts), read when the typed word starts
   * with "#". Its channels come after the ones you are in.
   */
  knownChannels?: () => readonly ChannelEntry[];
  myNick: string;
  /** The server's casemapping. Nicks it sees as one are offered once. See nameKey. */
  casemapping: Casemapping;
}

/** One match for the word before the cursor, as Tab puts it in and the list shows it. */
export interface Completion {
  /** The whole input line with the match put in: "alice: ", "/join ". */
  line: string;
  /** The match as the list shows it: "alice", "/join", "#rust". */
  label: string;
  /** The UTF-16 indexes in `label` of the characters the typed word matched. */
  highlights: number[];
  kind: "command" | "channel" | "nick";
  /** Shown muted on the right of the list: a channel's user count. */
  detail?: string;
}

/** At most this many channels from the channel list are offered, as in the picker. */
export const MAX_KNOWN_CHANNELS = MAX_CHANNEL_ROWS;

interface Ranked {
  name: string;
  positions: number[];
}

/** Orders candidates that rank the same. */
type Tiebreak = (a: string, b: string) => number;

const byName: Tiebreak = (a, b) => a.localeCompare(b);

/**
 * The candidates that match `query`, best first, in two tiers:
 *
 *  - `prefix`: those that start with the query ("al" -> "alice"), by `tiebreak`.
 *  - `rest`: the other fuzzy matches ("al" -> "kalle", "xanadu_l"), by fzf score
 *    (see fuzzy.ts), then by `tiebreak`.
 *
 * Case and accents are ignored, as in the omnibox.
 */
function rankTiers(
  query: string,
  candidates: Iterable<string>,
  tiebreak: Tiebreak = byName,
): { prefix: Ranked[]; rest: Ranked[] } {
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
  readonly list: readonly ChannelEntry[];
  readonly casemapping: Casemapping;
  readonly names: readonly string[];
  readonly users: ReadonlyMap<string, number>;
  readonly keys: ReadonlyMap<string, string>;
  last?: { query: string; matched: readonly string[]; tiers: { prefix: Ranked[]; rest: Ranked[] } };
}

let knownIndex: KnownIndex | undefined;

function knownIndexFor(list: readonly ChannelEntry[], casemapping: Casemapping): KnownIndex {
  if (knownIndex?.list === list && knownIndex.casemapping === casemapping) return knownIndex;
  const users = new Map<string, number>();
  const keys = new Map<string, string>();
  const seen = new Set<string>();
  for (const entry of list) {
    const k = nameKey(entry.name, casemapping);
    if (seen.has(k)) continue;
    seen.add(k);
    users.set(entry.name, entry.users);
    keys.set(entry.name, k);
  }
  knownIndex = { list, casemapping, names: [...users.keys()], users, keys };
  return knownIndex;
}

/**
 * The channels of the list that match `query`, ranked, bigger channels first as in the
 * channel picker. A query that only adds letters to the last one searches only the last
 * matches: every name that matches "#rus" also matched "#ru".
 */
function searchKnown(index: KnownIndex, query: string): { prefix: Ranked[]; rest: Ranked[] } {
  const last = index.last;
  if (last?.query === query) return last.tiers;
  const candidates = last && query.startsWith(last.query) ? last.matched : index.names;
  const byUsers: Tiebreak = (a, b) => index.users.get(b)! - index.users.get(a)! || byName(a, b);
  const tiers = rankTiers(query, candidates, byUsers);
  index.last = { query, matched: [...tiers.prefix, ...tiers.rest].map((r) => r.name), tiers };
  return tiers;
}

/**
 * Splits `input` before its last word, the one Tab completes:
 *
 *   "hello al" -> { before: "hello ", word: "al" }
 */
export function splitLastWord(input: string): { before: string; word: string } {
  const lastSpace = input.lastIndexOf(" ");
  return { before: input.slice(0, lastSpace + 1), word: input.slice(lastSpace + 1) };
}

/**
 * The matches for the last word of `input`, best first. Each one carries the whole new
 * input line, so Tab can put it in as it is.
 */
export function getCompletions(
  input: string,
  ctx: CompletionContext,
): Completion[] {
  // Don't complete if input ends with whitespace
  if (!input || /\s$/.test(input)) return [];

  const { before, word: token } = splitLastWord(input);
  if (!token) return [];

  // 1. Slash command at start of line
  if (before === "" && token.startsWith("/")) {
    const matches = rankCandidates(token.slice(1), SLASH_COMMANDS.map((c) => c.name));
    return matches.map(({ name, positions }) => ({
      line: `/${name} `,
      label: `/${name}`,
      // The label starts with "/", so the name's positions move by one.
      highlights: positions.map((p) => p + 1),
      kind: "command",
    }));
  }

  // 2. Channel name (#...): the ones you are in, and the rest of the channel list.
  if (token.startsWith("#")) {
    const index = knownIndexFor(ctx.knownChannels?.() ?? [], ctx.casemapping);
    const joinedKeys = new Set(ctx.channels.map((name) => nameKey(name, ctx.casemapping)));
    const channel = ({ name, positions }: Ranked): Completion => ({
      line: `${before}${name} `,
      label: name,
      highlights: positions,
      kind: "channel",
      detail: index.users.get(name)?.toLocaleString("en-US"),
    });
    const joined = rankTiers(token, ctx.channels);
    const known = searchKnown(index, token);
    const notJoined = (r: Ranked) => !joinedKeys.has(index.keys.get(r.name)!);
    const knownPrefix = known.prefix.filter(notJoined).slice(0, MAX_KNOWN_CHANNELS);
    const knownRest = known.rest.filter(notJoined).slice(0, MAX_KNOWN_CHANNELS - knownPrefix.length);
    // A channel that starts with the word beats one that only matches it fuzzily, even
    // one you are in: "#ru" -> "#rust" (known) before "#trust-me" (joined).
    return [...joined.prefix, ...knownPrefix, ...joined.rest, ...knownRest].map(channel);
  }

  // 3. Nick completion (channel users + recent speakers, excluding self)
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
  const matches = rankCandidates(token, nickMap.values(), byRecency);
  const suffix = before === "" ? ": " : " ";
  return matches.map(({ name, positions }) => ({
    line: `${before}${name}${suffix}`,
    label: name,
    highlights: positions,
    kind: "nick",
  }));
}

import { SLASH_COMMANDS } from "../irc/commands.ts";
import { type Casemapping, nameKey } from "../irc/names.ts";
import type { ChatMessage, NickEntry } from "../types.ts";
import { fuzzyMatch } from "./fuzzy.ts";

interface CompletionContext {
  users: NickEntry[];
  messages: ChatMessage[];
  channels: string[];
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
}

interface Ranked {
  name: string;
  positions: number[];
}

/**
 * The candidates that match `query`, best first:
 *
 *  1. Those that start with the query ("al" -> "alice"), recent speakers first, then
 *     by name.
 *  2. The rest of the fuzzy matches ("al" -> "kalle", "xanadu_l"), by fzf score
 *     (see fuzzy.ts), then recent speakers first, then by name.
 *
 * Case and accents are ignored, as in the omnibox.
 */
function rankCandidates(
  query: string,
  candidates: string[],
  /** Recent speakers first, by candidate. */
  recentOrder?: Map<string, number>,
): Ranked[] {
  const recency = (name: string) => recentOrder?.get(name) ?? Number.POSITIVE_INFINITY;
  const byRecencyThenName = (a: Ranked, b: Ranked) =>
    recency(a.name) - recency(b.name) || a.name.localeCompare(b.name);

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

  prefix.sort(byRecencyThenName);
  rest.sort((a, b) => b.score - a.score || byRecencyThenName(a.ranked, b.ranked));
  return [...prefix, ...rest.map((r) => r.ranked)];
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

  // 2. Channel name (#...)
  if (token.startsWith("#")) {
    const matches = rankCandidates(token, ctx.channels);
    return matches.map(({ name, positions }) => ({
      line: `${before}${name} `,
      label: name,
      highlights: positions,
      kind: "channel",
    }));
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
  const matches = rankCandidates(token, [...nickMap.values()], rankOf);
  const suffix = before === "" ? ": " : " ";
  return matches.map(({ name, positions }) => ({
    line: `${before}${name}${suffix}`,
    label: name,
    highlights: positions,
    kind: "nick",
  }));
}

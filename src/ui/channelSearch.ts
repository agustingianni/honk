/**
 * Search in a Channel list (#281): the channel name ranks as the omnibox ranks (fzf
 * style), then come channels whose topic holds the words.
 *
 *   "rust" -> ##rust(1051) #debian-rust(182) #gentoo-rust(70) ... then #python, whose
 *             topic says "rust bindings"
 *
 * The omnibox ranking is not run on topics: on 31,500 channels it took up to 67 ms per
 * key, against 4 to 9 ms for this (see docs/research/channel-list.md).
 */

import { type ChannelEntry, type ChannelList, isLoading } from "../irc/channelList.ts";
import type { ServerState } from "../types.ts";
import { fuzzyMatch } from "./fuzzy.ts";
import { glyphs } from "./glyphs.ts";

/**
 * True for a Server with a Channel list to show: a real server, not the welcome screen or
 * the demo, which have no host to ask.
 */
export function canListChannels(server: ServerState | undefined): boolean {
  return Boolean(server?.config.host);
}

/** The picker shows at most this many channels. */
export const MAX_CHANNEL_ROWS = 200;

export interface ChannelHit {
  channel: ChannelEntry;
  /** Where the query matched in the name; empty for a topic match. */
  highlights: readonly number[];
}

/** The channels that match `query`, best first, at most MAX_CHANNEL_ROWS. */
export function searchChannels(query: string, channels: readonly ChannelEntry[]): ChannelHit[] {
  const q = query.trim();
  const byUsers = (a: ChannelEntry, b: ChannelEntry) => b.users - a.users;
  if (!q) {
    return [...channels]
      .sort(byUsers)
      .slice(0, MAX_CHANNEL_ROWS)
      .map((channel) => ({ channel, highlights: [] }));
  }
  const lower = q.toLowerCase();
  const words = lower.split(/\s+/);
  const byName: { channel: ChannelEntry; score: number; highlights: number[] }[] = [];
  const byTopic: ChannelEntry[] = [];
  for (const channel of channels) {
    const match = fuzzyMatch(q, channel.name);
    if (match) byName.push({ channel, score: match.score, highlights: match.positions });
    else if (lower.length >= 2 && holdsAll(channel.topic.toLowerCase(), words)) byTopic.push(channel);
  }
  byName.sort((a, b) => b.score - a.score || byUsers(a.channel, b.channel));
  byTopic.sort(byUsers);
  const hits: ChannelHit[] = byName.map(({ channel, highlights }) => ({ channel, highlights }));
  for (const channel of byTopic) hits.push({ channel, highlights: [] });
  return hits.slice(0, MAX_CHANNEL_ROWS);
}

/** True if `text` holds every one of `words`, in any order. */
function holdsAll(text: string, words: readonly string[]): boolean {
  return words.every((w) => text.includes(w));
}

/**
 * The line above the Channel list:
 *
 *   "Channels on libera   1,834..."                     the first list, still loading
 *   "Channels on libera   6,556   updated 3 min ago"    a list
 *
 * then "   refreshing..." while a new list loads, and "   + small ones" for a
 * list that has channels with 1 or 2 users too.
 */
export function channelListHeader(serverName: string, list: ChannelList | undefined, now: number): string {
  const title = `Channels on ${serverName}`;
  if (!list) return title;
  const loading = isLoading(list);
  if (list.updatedAt === undefined) {
    return loading && list.received > 0 ? `${title}   ${list.received.toLocaleString("en-US")}${glyphs.ellipsis}` : title;
  }
  const parts = [title, list.channels.length.toLocaleString("en-US"), `updated ${age(now - list.updatedAt)}`];
  if (loading) parts.push(`refreshing${glyphs.ellipsis}`);
  if (list.includeSmall) parts.push("+ small ones");
  return parts.join("   ");
}

/** "just now", "3 min ago", "2 h ago", "6 d ago". */
function age(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

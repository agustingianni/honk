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

import type { ChannelEntry } from "../irc/channelList.ts";
import { fuzzyMatch } from "./fuzzy.ts";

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
  const byName: { channel: ChannelEntry; score: number; highlights: number[] }[] = [];
  const byTopic: ChannelEntry[] = [];
  for (const channel of channels) {
    const match = fuzzyMatch(q, channel.name);
    if (match) byName.push({ channel, score: match.score, highlights: match.positions });
    else if (lower.length >= 2 && channel.topic.toLowerCase().includes(lower)) byTopic.push(channel);
  }
  byName.sort((a, b) => b.score - a.score || byUsers(a.channel, b.channel));
  byTopic.sort(byUsers);
  const hits: ChannelHit[] = byName.map(({ channel, highlights }) => ({ channel, highlights }));
  for (const channel of byTopic) hits.push({ channel, highlights: [] });
  return hits.slice(0, MAX_CHANNEL_ROWS);
}

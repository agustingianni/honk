/**
 * Bridge bots (#769): a bot that copies messages from Discord, Matrix or Telegram into
 * a channel posts each one under its own nick, with the real name in the text. honk
 * shows such a line under the real name, as a Relayed line:
 *
 *   d: <alice> morning            -> alice@d: morning
 *   d: [discord] <alice> morning  -> alice@d: morning
 *
 * The bots are the "bridges" of a Server. The Log keeps the raw line; the Core turns it
 * into a Relayed line each time it builds a ChatMessage, so adding or removing a bot
 * changes old Lines too.
 */

import type { ChatMessage } from "../types.ts";
import { stripIrcFormatting } from "../notify.ts";
import { type IgnoreMatcher, isIgnored, maskParts } from "./ignore.ts";
import { type Casemapping, nameKey } from "./protocol/casemapping.ts";

/** A mIRC formatting code: bold, color, reset and so on. */
const CODE = String.raw`(?:[\x02\x0f\x11\x16\x1d\x1e\x1f]|\x03(?:\d{1,2}(?:,\d{1,2})?)?|\x04(?:[0-9a-fA-F]{6}(?:,[0-9a-fA-F]{6})?)?)*`;

/**
 * The two formats bridges use by default: discord-irc's "<name> text", and the
 * "[protocol] <name> text" of matterbridge's sample config. Formatting codes may come
 * around each part: discord-irc colors the name. The protocol has a letter, so the
 * "[@] " honk puts before a line to a channel's ops is no protocol.
 */
const RELAYED = new RegExp(`^${CODE}(?:\\[[^\\]]*[A-Za-z][^\\]]*\\]${CODE} ${CODE})?<([^>]+)>${CODE} ([\\s\\S]*)$`);

/**
 * The zero-width characters a bridge puts in a name so that the IRC user with that nick
 * is not pinged. The Log's search leaves them out too (see search.ts).
 */
export const INVISIBLE_CODES = [0x200b, 0x200c, 0x200d, 0x2060, 0xfeff] as const;
const INVISIBLE = new RegExp(`[${INVISIBLE_CODES.map((c) => String.fromCharCode(c)).join("")}]`, "g");

/**
 * The real name and the text of a bridged line, or undefined when the text is in no
 * known format. Formatting codes and zero-width spaces leave the name; the text keeps
 * its own formatting:
 *
 *   "<alice> morning"                -> { name: "alice", text: "morning" }
 *   "[discord] <\x0304alice\x03> hi" -> { name: "alice", text: "hi" }
 *   "alice: morning"                 -> undefined
 */
export function parseRelayed(text: string): { name: string; text: string } | undefined {
  const match = RELAYED.exec(text);
  if (!match) return undefined;
  const name = stripIrcFormatting(match[1]!).replace(INVISIBLE, "").trim();
  return name ? { name, text: match[2]! } : undefined;
}

/**
 * The nick an entry of "bridges" names, as the Log can match it: "d" and "d!*@*" name
 * "d". Undefined for a mask with a wildcard in its nick, or one that limits the user or
 * host, which matches no Log row (see isBridgeBot).
 *
 *   "d" -> "d"     "d!*@bridge.example.org" -> undefined     "relay*" -> undefined
 */
export function bridgeEntryNick(entry: string): string | undefined {
  const [nick, user, host] = maskParts(entry);
  return /[*?]/.test(nick) || user !== "*" || host !== "*" ? undefined : nick;
}

/**
 * True if `source` is a Bridge bot, by the "bridges" compiled with compileIgnoreList
 * (an entry is a nick or a nick!user@host mask, as in "ignore"). A live line has "nick!user@host", and each part of
 * a mask must match. A line from the Log has only its nick: a mask that limits the user
 * or host never matches it, as in "ignore", so a fake bot's line in the Log stays its own:
 *
 *   ["d!*@bridge.example.org"], "d!relay@bridge.example.org" -> true
 *   ["d!*@bridge.example.org"], "d!x@evil.example.net"       -> false
 *   ["d!*@bridge.example.org"], "d"                          -> false
 *   ["d"], "d"                                               -> true
 */
export function isBridgeBot(matchers: readonly IgnoreMatcher[], source: string, mapping: Casemapping): boolean {
  return isIgnored(matchers, source, "msgs", mapping);
}

/**
 * True if an entry of `matchers` names `nick`, by the nick part of its mask: the bot of a
 * Relayed line on screen is still a Bridge bot after the list changed.
 */
export function namesBridge(matchers: readonly IgnoreMatcher[], nick: string, mapping: Casemapping): boolean {
  const key = nameKey(nick, mapping);
  return matchers.some((m) => !m.parts[0] || m.parts[0].test(key));
}

/**
 * `line`, a message from a Bridge bot, as a Relayed line: under the real name, with no
 * bot mark, never your own. Undefined for an action, a notice, or a text in no known
 * format, which stay lines from the bot. The caller checks that `line.from` is a Bridge
 * bot and that the line is in a channel.
 *
 *   from "d", "<alice> morning" -> from "alice", "morning", relay { bot: "d", text: "<alice> morning" }
 */
export function relayedLine(line: ChatMessage): ChatMessage | undefined {
  if (line.kind !== "message" || line.relay || !line.from) return undefined;
  const relayed = parseRelayed(line.text);
  if (!relayed) return undefined;
  const { bot: mark, isSelf: _self, ...rest } = line;
  const relay = { bot: line.from, text: line.text, ...(mark && { mark }) };
  return { ...rest, from: relayed.name, text: relayed.text, relay };
}

/**
 * `relay` applied to `line`, whose text is `sent` with a prefix honk put before it, such
 * as the "[@] " of a line to a channel's ops: the bridge's format is read from `sent`, and
 * the prefix stays before the relayed text.
 *
 *   "[@] <bob> hi" sent as "<bob> hi" -> from bob, "[@] hi"
 */
export function relayedWithPrefix(line: ChatMessage, sent: string, relay: (line: ChatMessage) => ChatMessage): ChatMessage {
  const prefix = line.text.endsWith(sent) ? line.text.slice(0, line.text.length - sent.length) : "";
  const relayed = relay({ ...line, text: sent });
  if (!relayed.relay) return line;
  return { ...relayed, text: prefix + relayed.text, relay: { ...relayed.relay, text: line.text } };
}

/** A Relayed line as the Bridge bot sent it, as relayedLine took it, with its bot mark. */
export function rawLine(line: ChatMessage): ChatMessage {
  if (!line.relay) return line;
  const { relay, ...rest } = line;
  return { ...rest, from: relay.bot, text: relay.text, ...(relay.mark && { bot: true }) };
}

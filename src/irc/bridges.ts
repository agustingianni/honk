/**
 * Bridge bots (#769): a bot that copies messages from Discord, Matrix or Telegram into
 * a channel posts each one under its own nick, with the real name in the text. honk
 * shows such a line under the real name, as a Relayed line:
 *
 *   d: <alice> morning  -> alice@d: morning
 *
 * The bots are the "bridges" of a Server, a list of nicks. The Log keeps the raw line;
 * the Core turns it into a Relayed line each time it builds a ChatMessage, so adding or
 * removing a bot changes old Lines too.
 */

import type { ChatMessage } from "../types.ts";
import { stripIrcFormatting } from "../notify.ts";
import { type Casemapping, nameKey } from "./protocol/casemapping.ts";

/** discord-irc's format, "<name> text". Its "ircNickColor" puts color codes inside the brackets. */
const RELAYED = /^<([^>]+)> ([\s\S]*)$/;

/**
 * The real name and the text of a bridged line, or undefined when the text is not in
 * the "<name> text" format. Formatting codes leave the name; the text keeps its own:
 *
 *   "<alice> morning"            -> { name: "alice", text: "morning" }
 *   "<\x0304alice\x0f> morning"  -> { name: "alice", text: "morning" }
 *   "alice: morning"             -> undefined
 */
export function parseRelayed(text: string): { name: string; text: string } | undefined {
  const match = RELAYED.exec(text);
  if (!match) return undefined;
  const name = stripIrcFormatting(match[1]!).trim();
  return name ? { name, text: match[2]! } : undefined;
}

/** True if `nick` is one of `bridges`, compared with the server's casemapping. */
export function isBridgeNick(bridges: readonly string[], nick: string, mapping: Casemapping): boolean {
  const key = nameKey(nick, mapping);
  return bridges.some((b) => nameKey(b, mapping) === key);
}

/**
 * `line`, a message from a Bridge bot, as a Relayed line: under the real name, with no
 * bot mark. Undefined for an action, a notice, or a text not in the format, which stay
 * lines from the bot. The caller checks that `line.from` is a Bridge bot and that the
 * line is in a channel.
 *
 *   from "d", "<alice> morning" -> from "alice", "morning", relay { bot: "d", text: "<alice> morning" }
 */
export function relayedLine(line: ChatMessage): ChatMessage | undefined {
  if (line.kind !== "message" || line.relay || !line.from) return undefined;
  const relayed = parseRelayed(line.text);
  if (!relayed) return undefined;
  const { bot: _mark, ...rest } = line;
  return { ...rest, from: relayed.name, text: relayed.text, relay: { bot: line.from, text: line.text } };
}

/** A Relayed line as the Bridge bot sent it, as relayedLine took it. */
export function rawLine(line: ChatMessage): ChatMessage {
  if (!line.relay) return line;
  const { relay, ...rest } = line;
  return { ...rest, from: relay.bot, text: relay.text };
}

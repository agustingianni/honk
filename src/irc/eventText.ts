import type { ChatMessage } from "../types.ts";

/**
 * How Events read in a Buffer, such as "alice joined #honk". The chat pane and the
 * Context view of a search both use these, so the two read the same.
 */

/** " (reason)", or nothing for no reason. */
const reason = (text: string | undefined) => (text ? ` (${text})` : "");

export const joinText = (who: string, channel: string) => `${who} joined ${channel}`;
/** Your own join. A Line from the Log reads the same, so the two match as Replays. */
export const selfJoinText = (channel: string) => `You joined ${channel}`;
export const partText = (who: string, channel: string, why?: string) =>
  `${who} left ${channel}${reason(why)}`;
export const quitText = (who: string, why?: string) => `${who} quit${reason(why)}`;
/** How someone came or went in a join, part, or quit Event. */
export type Move = "join" | "part" | "quit";

/**
 * Who came or went in `line`, read back from its text, or null for any other Line
 * (your own join too). A nick has no space, so the first word is the nick and the
 * second tells the Move: "carol joined #rust", "frank left #rust", "gus quit".
 */
export function eventMove(line: ChatMessage): { nick: string; move: Move } | null {
  if (line.isSelf || (line.kind !== "join" && line.kind !== "part")) return null;
  const [nick, verb] = line.text.split(" ", 2);
  const move = verb === "joined" ? "join" : verb === "left" ? "part" : verb === "quit" ? "quit" : null;
  return nick && move ? { nick, move } : null;
}

export const nickText = (oldNick: string, newNick: string) => `${oldNick} is now known as ${newNick}`;
export const kickText = (nick: string, by: string, why?: string) =>
  `${nick} was kicked by ${by}${reason(why)}`;
/** The kick of you, in the channel you were kicked from. */
export const selfKickText = (by: string, channel: string, why?: string) =>
  `${by} kicked you from ${channel}${reason(why)}`;
/** A Redacted line: its text is gone, and who deleted it shows instead. */
export const redactedText = (by: string) => `[message deleted by ${by}]`;

/**
 * `m` as a Redacted line: a plain message, with its text gone. A new Line like this is
 * never unread (isReadableLine); `isMention: false` clears the highlight of one that was
 * already shown.
 */
export function redactedMessage(m: ChatMessage, by: string): ChatMessage {
  return { ...m, kind: "message", text: redactedText(by), isMention: false, redactedBy: by };
}
export const topicText = (who: string, topic: string) =>
  topic ? `${who} changed the topic to: ${topic}` : `${who} cleared the topic`;

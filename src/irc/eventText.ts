import { stripIrcFormatting } from "../notify.ts";
import type { ChatMessage } from "../types.ts";

/**
 * How Events read in a Buffer, such as "alice joined #honk". The chat pane and the
 * Context view of a search both use these, so the two read the same.
 */

/**
 * " (reason)", or nothing for no reason. The reason keeps its formatting codes: the pane
 * draws these Lines with LinkedText, which removes them and ends a link where a code was.
 * A reason of only codes reads as no reason.
 */
/** False for no reason, or one made only of formatting codes. */
const hasReason = (text: string | undefined): text is string => Boolean(text && stripIrcFormatting(text).trim());
const reason = (text: string | undefined) => (hasReason(text) ? ` (${text})` : "");

export const joinText = (who: string, channel: string) => `${who} joined ${channel}`;
/** Your own join. A Line from the Log reads the same, so the two match as Replays. */
export const selfJoinText = (channel: string) => `You joined ${channel}`;
export const partText = (who: string, channel: string, why?: string) =>
  `${who} left ${channel}${reason(why)}`;
export const quitText = (who: string, why?: string) => `${who} quit${reason(why)}`;
export const nickText = (oldNick: string, newNick: string) => `${oldNick} is now known as ${newNick}`;
/** In a DM, when MONITOR says its nick went offline or came back. See monitor.ts. */
export const offlineText = (nick: string) => `${nick} is offline`;
export const backOnlineText = (nick: string) => `${nick} is back online`;
export const renameText = (by: string, oldName: string, newName: string, why?: string) =>
  `${by} renamed ${oldName} to ${newName}${reason(why)}`;
/** In *status, when a channel your config names was renamed. honk never edits the config. */
export const configRenameHint = (configName: string, newName: string) =>
  `${configName} in your config is now ${newName}. honk joins ${newName} from now on; you can change "${configName}" to "${newName}" in your config.`;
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
/** A mode change in a channel: "ChanServ sets +o goose", "alice sets +b *!*@spam". */
export const modeText = (who: string, modes: string) => `${who} sets ${modes}`;
/** Your own modes changed: "Your modes: +iw", and who set them when it was not you. */
export const userModeText = (modes: string, by?: string) => `Your modes: ${modes}${by ? ` (set by ${by})` : ""}`;
/** The answer to /umode (221): "Your modes are +iwx", or "You have no modes set". */
export const userModesReplyText = (letters: string) => (letters ? `Your modes are +${letters}` : "You have no modes set");
/** 396: "Your host is now user/goose". */
export const hiddenHostText = (host: string) => `Your host is now ${host}`;
/** A WALLOPS: "Wallops from oper: maintenance at 10:00". */
export const wallopsText = (from: string, text: string) => `Wallops from ${from || "the server"}: ${text}`;
/** A KILL of you: "You were killed by oper: Killed (spam)". */
export const killText = (by: string, why: string) =>
  `You were killed by ${by || "the server"}${hasReason(why) ? `: ${why}` : ""}`;
export const topicText = (who: string, topic: string) =>
  topic ? `${who} changed the topic to: ${topic}` : `${who} cleared the topic`;

/** A time in Unix seconds from a reply, as "2026-11-28 14:03". Undefined for none, 0, or one out of range. */
export function unixDate(seconds: string): string | undefined {
  const date = new Date(Number(seconds) * 1000);
  return date.getTime() > 0 ? dateTime(date) : undefined;
}

/** A local date and time, such as "2026-11-28 14:03". */
function dateTime(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

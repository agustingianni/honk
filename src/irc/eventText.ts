import { stripIrcFormatting } from "../notify.ts";
import { oneLine } from "../safeText.ts";
import type { ChatMessage } from "../types.ts";

/**
 * How Events read in a Buffer, such as "alice joined #honk". The chat pane and the
 * Context view of a search both use these, so the two read the same.
 */

/** False for no reason, or one made only of formatting codes. */
const hasReason = (text: string | undefined): text is string => Boolean(text && stripIrcFormatting(text).trim());
/**
 * " (reason)", or nothing for no reason. The reason keeps its formatting codes: the pane
 * draws these Lines with LinkedText, which removes them and ends a link where a code was.
 * A reason of only codes reads as no reason. It stays on one row: LinkedText shows a
 * "\n" as a new row, and that is for honk's own messages.
 */
const reason = (text: string | undefined) => (hasReason(text) ? ` (${oneLine(text)})` : "");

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
  `${configName} in your config is now ${newName}. honk joins ${newName} from now on.\nYou can change "${configName}" to "${newName}" in your config.`;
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
export const wallopsText = (from: string, text: string) => `Wallops from ${from || "the server"}: ${oneLine(text)}`;
/** A KILL of you: "You were killed by oper: Killed (spam)". */
export const killText = (by: string, why: string) =>
  `You were killed by ${by || "the server"}${hasReason(why) ? `: ${oneLine(why)}` : ""}`;
export const topicText = (who: string, topic: string) =>
  topic ? `${who} changed the topic to: ${oneLine(topic)}` : `${who} cleared the topic`;

/** A time in Unix seconds from a reply, as "2026-11-28 14:03". Undefined for none, 0, or one out of range. */
export function unixDate(seconds: string): string | undefined {
  const date = new Date(Number(seconds) * 1000);
  return date.getTime() > 0 ? dateTime(date) : undefined;
}

/** A local date and time, such as "2026-11-28 14:03". */
function dateTime(date: Date): string {
  return stamp(date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes());
}

/** "2026-11-28 14:03", from its numbers. `month` counts from 1. */
function stamp(year: number, month: number, day: number, hour: number, minute: number): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${year}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(minute)}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAY = "(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)";
const MONTH = `(${MONTHS.join("|")})`;
const CLOCK = "(\\d{2}):(\\d{2}):(\\d{2})";
/** A zone after the time, if the server names one. */
const ZONE = "(?: (GMT|UTC|[+-]\\d{4}))?";

/**
 * The time formats servers write in a WHOWAS 312, each with the order of its fields:
 * the month, the day, the year, then the hour, minute and second.
 */
const SERVER_TIMES: readonly { re: RegExp; order: readonly number[] }[] = [
  // Solanum "Tue Dec 1 17:10:19 2026", IRCnet "Tue Dec  1 17:10:30 2026"
  { re: new RegExp(`^${WEEKDAY} ${MONTH} {1,2}(\\d{1,2}) ${CLOCK} (\\d{4})${ZONE}$`), order: [1, 2, 6, 3, 4, 5] },
  // InspIRCd "Tue 01 Dec 2026 17:10:48"
  { re: new RegExp(`^${WEEKDAY} (\\d{2}) ${MONTH} (\\d{4}) ${CLOCK}${ZONE}$`), order: [2, 1, 3, 4, 5, 6] },
  // An HTTP date, as fakeircd sends: "Mon, 01 Dec 2026 10:00:00 GMT"
  { re: new RegExp(`^${WEEKDAY}, (\\d{2}) ${MONTH} (\\d{4}) ${CLOCK}${ZONE}$`), order: [2, 1, 3, 4, 5, 6] },
];

/**
 * The time a server writes in a WHOWAS reply, as honk shows other times. Undefined for
 * a format honk does not know, or a date that does not exist: show the text as it is.
 *
 *   "Mon, 01 Dec 2026 10:00:00 GMT"  -> "2026-12-01 11:00" (in your time zone, here CET)
 *   "Tue Dec 1 17:10:19 2026"        -> "2026-12-01 17:10, server time"
 *
 * Without a zone, the time is the server's clock, which may be its local time, so honk
 * does not convert it. The weekday is not checked.
 */
export function serverTime(text: string): string | undefined {
  for (const { re, order } of SERVER_TIMES) {
    const m = re.exec(text.trim());
    if (!m) continue;
    const [month, day, year, hour, minute, second] = order.map((i) => m[i]!) as [string, ...string[]];
    const [mo, d, y, h, mi, sec] = [MONTHS.indexOf(month), Number(day), Number(year), Number(hour), Number(minute), Number(second)];
    const utc = new Date(Date.UTC(y, mo, d, h, mi, sec));
    // Date.UTC rolls "Feb 30" or "25:00" over to another day: such a date does not exist.
    const fields = [utc.getUTCFullYear(), utc.getUTCMonth(), utc.getUTCDate(), utc.getUTCHours(), utc.getUTCMinutes(), utc.getUTCSeconds()];
    if (fields.join() !== [y, mo, d, h, mi, sec].join()) return undefined;
    const zone = m[7];
    if (!zone) return `${stamp(y, mo + 1, d, h, mi)}, server time`;
    if (zone === "GMT" || zone === "UTC") return dateTime(utc);
    // "+0130": 1 hour 30 minutes ahead of UTC. No zone is more than 14 hours away.
    const [zoneHours, zoneMinutes] = [Number(zone.slice(1, 3)), Number(zone.slice(3))];
    if (zoneHours > 14 || zoneMinutes > 59) return undefined;
    const offset = (zone[0] === "-" ? -1 : 1) * (zoneHours * 60 + zoneMinutes);
    return dateTime(new Date(utc.getTime() - offset * 60_000));
  }
  return undefined;
}

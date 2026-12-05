/**
 * Answers the CTCP queries VERSION, CLIENTINFO, PING and TIME, and no others. Example:
 *
 *   :alice!a@h PRIVMSG goose :\x01VERSION\x01
 *     -> NOTICE alice :\x01VERSION honk v0.2.0 - https://agustingianni.github.io/honk/\x01
 *   :alice!a@h PRIVMSG goose :\x01CLIENTINFO\x01
 *     -> NOTICE alice :\x01CLIENTINFO ACTION CLIENTINFO PING TIME VERSION\x01
 *   :alice!a@h PRIVMSG goose :\x01PING 1733061802123\x01
 *     -> NOTICE alice :\x01PING 1733061802123\x01
 *   :alice!a@h PRIVMSG goose :\x01TIME\x01
 *     -> NOTICE alice :\x01TIME 2026-12-01T14:03:22Z\x01
 *
 * The replies tell as little as they can. VERSION gives the honk version, but not
 * the OS or the CPU. PING sends back the asker's own text. TIME gives the time in
 * UTC, which everyone knows already; "ctcpTime": "local" gives your local time with
 * its offset instead, which tells your time zone. Nothing shows on the screen, and
 * "ctcpReplies": false in the config turns all of this off (the manager then passes
 * no query here).
 *
 * honk answers only a query sent to you, in a DM. A query to a channel asks everyone
 * in it at once, and gets no answer. It also answers at most one query per server
 * every REPLY_INTERVAL_MS, so a flood of queries can't make the server disconnect
 * honk for flooding. The manager never passes a query a bouncer plays back: one in
 * a History batch, or one whose server time is a minute old or more.
 */

import { systemClock, type Clock } from "../clock.ts";
import { VERSION, WEBSITE } from "../version.ts";
import type { ChatView } from "./chat.ts";
import { isUserSender } from "./names.ts";
import { byteLength, type Ctcp, type Snapshot } from "./protocol/index.ts";
import type { CtcpTime } from "../types.ts";

/** At most one reply per server in this time. */
export const REPLY_INTERVAL_MS = 2000;

/**
 * The longest PING text honk sends back. With a longer one, the NOTICE and the
 * prefix the server puts in front could be longer than a line may be, and real
 * clients send a number.
 */
export const MAX_PING_BYTES = 300;

/** What a reply may depend on: the time now (clock ms), and the "ctcpTime" setting. */
export interface ReplyContext {
  now: number;
  time?: CtcpTime;
}

/** The reply text after the command, for each query honk answers, or undefined for none. */
const ANSWERS: Record<string, (text: string, c: ReplyContext) => string | undefined> = {
  VERSION: () => `honk ${VERSION} - ${WEBSITE}`,
  CLIENTINFO: () => ["ACTION", ...Object.keys(ANSWERS)].sort().join(" "),
  // A \x01 inside would end the reply early.
  PING: (text) => (byteLength(text) <= MAX_PING_BYTES && !text.includes("\x01") ? text : undefined),
  TIME: (_text, c) => isoTime(c.now, c.time === "local" ? -new Date(c.now).getTimezoneOffset() : undefined),
};

/**
 * `ms` as ISO 8601 to the second: in UTC with no offset, else in the time zone
 * `offsetMinutes` east of UTC:
 *
 *   isoTime(Date.UTC(2026, 11, 1, 14, 3, 22))       -> "2026-12-01T14:03:22Z"
 *   isoTime(Date.UTC(2026, 11, 1, 14, 3, 22), 60)   -> "2026-12-01T15:03:22+01:00"
 *   isoTime(Date.UTC(2026, 11, 1, 14, 3, 22), -330) -> "2026-12-01T08:33:22-05:30"
 */
export function isoTime(ms: number, offsetMinutes?: number): string {
  const seconds = Math.floor(ms / 1000) * 1000;
  if (offsetMinutes === undefined) return new Date(seconds).toISOString().slice(0, 19) + "Z";
  const shifted = new Date(seconds + offsetMinutes * 60_000).toISOString().slice(0, 19);
  const abs = Math.abs(offsetMinutes);
  const hhmm = `${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
  return `${shifted}${offsetMinutes < 0 ? "-" : "+"}${hhmm}`;
}

/**
 * The reply to a CTCP query, without the \x01 around it, or undefined for a query
 * honk does not answer:
 *
 *   VERSION    -> "VERSION honk v0.2.0 - https://agustingianni.github.io/honk/"
 *   CLIENTINFO -> "CLIENTINFO ACTION CLIENTINFO PING TIME VERSION"
 *   PING 12345 -> "PING 12345"
 *   TIME       -> "TIME 2026-12-01T14:03:22Z"
 *   USERINFO   -> undefined
 */
export function ctcpReply(ctcp: Ctcp, c: ReplyContext = { now: Date.now() }): string | undefined {
  const answer = Object.hasOwn(ANSWERS, ctcp.command) ? ANSWERS[ctcp.command] : undefined;
  const text = answer?.(ctcp.text, c);
  return text === undefined ? undefined : ctcpBody(ctcp.command, text);
}

/** What goes between the \x01 of a CTCP: ctcpBody("PING", "123") -> "PING 123", ctcpBody("VERSION", "") -> "VERSION". */
export function ctcpBody(command: string, text: string): string {
  return text ? `${command} ${text}` : command;
}

/**
 * True for a CTCP from a user to you alone: not to a channel or "@#channel", not from
 * yourself (such as the echo of your own), and not from a server.
 */
export function isCtcpToMe(v: ChatView, ctx: Snapshot): boolean {
  const me = ctx.fold(ctx.nick);
  return v.ctcp !== undefined && isUserSender(v.from) && ctx.fold(v.target) === me && ctx.fold(v.from) !== me;
}

/** What CtcpReplies needs from the manager. */
export interface CtcpRepliesHost {
  /** Sends "NOTICE nick :text" to the server. False when it could not, as before registration. */
  notice(serverId: string, nick: string, text: string): boolean;
  /** The "ctcpTime" setting as it is now: the time zone TIME tells. */
  time(): CtcpTime | undefined;
}

export class CtcpReplies {
  /** When each server last got a reply from here (clock ms). */
  private readonly lastReply = new Map<string, number>();

  constructor(
    private readonly host: CtcpRepliesHost,
    private readonly clock: Clock = systemClock,
  ) {}

  /** A live PRIVMSG, with the state of its event. Answers it if it is a query honk answers. */
  privmsg(serverId: string, v: ChatView, ctx: Snapshot): void {
    if (!v.ctcp || !isCtcpToMe(v, ctx)) return;
    const now = this.clock.now();
    const last = this.lastReply.get(serverId);
    if (last !== undefined && now - last < REPLY_INTERVAL_MS) return;
    const reply = ctcpReply(v.ctcp, { now, time: this.host.time() });
    if (!reply) return;
    if (this.host.notice(serverId, v.from, `\x01${reply}\x01`)) this.lastReply.set(serverId, now);
  }
}

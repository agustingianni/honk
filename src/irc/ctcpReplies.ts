/**
 * Answers the CTCP queries VERSION and CLIENTINFO, and no others. Example:
 *
 *   :alice!a@h PRIVMSG goose :\x01VERSION\x01
 *     -> NOTICE alice :\x01VERSION honk v0.2.0 - https://agustingianni.github.io/honk/\x01
 *   :alice!a@h PRIVMSG goose :\x01CLIENTINFO\x01
 *     -> NOTICE alice :\x01CLIENTINFO ACTION CLIENTINFO VERSION\x01
 *
 * The replies tell as little as they can. VERSION gives the honk version, but not
 * the OS or the CPU. TIME and PING get no answer: TIME would give your time zone.
 * Nothing shows on the screen, and "ctcpReplies": false in the config turns all of
 * this off (the manager then makes no CtcpReplies).
 *
 * honk answers only a query sent to you, in a DM. A query to a channel asks everyone
 * in it at once, and gets no answer. It also answers at most one query per server
 * every REPLY_INTERVAL_MS, so a flood of queries can't make the server disconnect
 * honk for flooding. A query a bouncer plays back is in a History batch, and the
 * manager never passes those here.
 */

import { systemClock, type Clock } from "../clock.ts";
import { VERSION } from "../version.ts";
import type { ChatView } from "./chat.ts";
import { isUserSender } from "./names.ts";
import type { Ctcp, Snapshot } from "./protocol/index.ts";

const WEBSITE = "https://agustingianni.github.io/honk/";

/** At most one reply per server in this time. */
export const REPLY_INTERVAL_MS = 2000;

/** The reply text after the command, for each query honk answers. */
const ANSWERS: Record<string, () => string> = {
  VERSION: () => `honk ${VERSION} - ${WEBSITE}`,
  CLIENTINFO: () => ["ACTION", ...Object.keys(ANSWERS)].sort().join(" "),
};

/**
 * The reply to a CTCP query, without the \x01 around it, or undefined for a query
 * honk does not answer:
 *
 *   VERSION    -> "VERSION honk v0.2.0 - https://agustingianni.github.io/honk/"
 *   CLIENTINFO -> "CLIENTINFO ACTION CLIENTINFO VERSION"
 *   TIME       -> undefined
 */
export function ctcpReply(ctcp: Ctcp): string | undefined {
  const answer = Object.hasOwn(ANSWERS, ctcp.command) ? ANSWERS[ctcp.command] : undefined;
  return answer && `${ctcp.command} ${answer()}`;
}

/** What CtcpReplies needs from the manager. */
export interface CtcpRepliesHost {
  /** Sends "NOTICE nick :text" to the server. False when it could not, as before registration. */
  notice(serverId: string, nick: string, text: string): boolean;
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
    if (!v.ctcp || !isUserSender(v.from)) return;
    const reply = ctcpReply(v.ctcp);
    if (!reply) return;
    // Only a query to you: not to a channel, "@#channel", or from yourself.
    const me = ctx.fold(ctx.nick);
    if (ctx.fold(v.target) !== me || ctx.fold(v.from) === me) return;
    const now = this.clock.now();
    const last = this.lastReply.get(serverId);
    if (last !== undefined && now - last < REPLY_INTERVAL_MS) return;
    if (this.host.notice(serverId, v.from, `\x01${reply}\x01`)) this.lastReply.set(serverId, now);
  }
}

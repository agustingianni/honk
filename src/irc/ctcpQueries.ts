/**
 * The CTCP queries you send with /ctcp and /ping, and the replies to them. A reply
 * is a NOTICE with \x01 around it. Example, with goose on the screen in #rust:
 *
 *   /ctcp bob version   -> PRIVMSG bob :\x01VERSION\x01
 *   :bob!b@h NOTICE goose :\x01VERSION WeeChat 4.1\x01
 *                       -> #rust: "bob: VERSION WeeChat 4.1"
 *   /ping bob           -> PRIVMSG bob :\x01PING 1733061802123\x01
 *   :bob!b@h NOTICE goose :\x01PING 1733061802123\x01, 184 ms later
 *                       -> #rust: "bob: 184 ms"
 *
 * A reply shows where the replies to your commands go: the Buffer on screen when it
 * is on that server, else *status. A reply nobody asked for, or one that comes after
 * ASK_TIMEOUT_MS, shows in *status, at most one per server every REPLY_INTERVAL_MS,
 * so a flood of them can't fill the screen. The manager never passes a reply a
 * bouncer plays back, in a History batch or not.
 */

import { systemClock, type Clock } from "../clock.ts";
import type { ChatView } from "./chat.ts";
import { ctcpBody, isCtcpToMe, REPLY_INTERVAL_MS } from "./ctcpReplies.ts";
import type { Snapshot } from "./protocol/index.ts";

/** How long honk waits for the reply to a query. A later reply counts as one nobody asked for. */
export const ASK_TIMEOUT_MS = 60_000;

/** A query you sent: to whom (nameKey), the command, its text, and when (clock ms). */
interface Ask {
  nick: string;
  command: string;
  text: string;
  at: number;
}

/** What CtcpQueries needs from the manager. */
export interface CtcpQueriesHost {
  /** Shows `text` where command replies go when `asked`, else in *status. */
  show(serverId: string, text: string, asked: boolean): void;
}

export class CtcpQueries {
  /** The queries of each server that wait for their reply, oldest first. */
  private readonly asks = new Map<string, Ask[]>();
  /** When each server last showed a reply nobody asked for (clock ms). */
  private readonly lastUnasked = new Map<string, number>();

  constructor(
    private readonly host: CtcpQueriesHost,
    private readonly clock: Clock = systemClock,
  ) {}

  /**
   * You send the CTCP `command` with `text` to `nick` (its nameKey). Returns what goes
   * between the \x01: a PING with no text gets the time now in ms, so its reply
   * gives the round trip.
   *
   *   ask("lab", "bob", "VERSION", "") -> "VERSION"
   *   ask("lab", "bob", "PING", "")    -> "PING 1733061802123"
   */
  ask(serverId: string, nick: string, command: string, text: string): string {
    const now = this.clock.now();
    const sent = command === "PING" && !text ? String(now) : text;
    this.live(serverId, now).push({ nick, command, text: sent, at: now });
    return ctcpBody(command, sent);
  }

  /** A live NOTICE, with the state of its event. Shows it if it is a CTCP reply to you. */
  notice(serverId: string, v: ChatView, ctx: Snapshot): void {
    const ctcp = v.ctcp;
    if (!ctcp || ctcp.command === "ACTION" || !isCtcpToMe(v, ctx)) return;
    const now = this.clock.now();
    const asks = this.live(serverId, now);
    const from = ctx.fold(v.from);
    // A PING reply must carry the text sent; another reply only its command.
    const i = asks.findIndex(
      (a) => a.nick === from && a.command === ctcp.command && (a.command !== "PING" || a.text === ctcp.text),
    );
    if (i !== -1) {
      const [ask] = asks.splice(i, 1);
      const shown = ask!.command === "PING" ? `${now - ask!.at} ms` : ctcpBody(ctcp.command, ctcp.text);
      return this.host.show(serverId, `${v.from}: ${shown}`, true);
    }
    const last = this.lastUnasked.get(serverId);
    if (last !== undefined && now - last < REPLY_INTERVAL_MS) return;
    this.lastUnasked.set(serverId, now);
    this.host.show(serverId, `${v.from}: ${ctcpBody(ctcp.command, ctcp.text)}`, false);
  }

  /** Forgets the queries of a server you close, so a reply after it comes back was not asked for. */
  forget(serverId: string): void {
    this.asks.delete(serverId);
    this.lastUnasked.delete(serverId);
  }

  /** The queries of a server still within ASK_TIMEOUT_MS. */
  private live(serverId: string, now: number): Ask[] {
    let asks = this.asks.get(serverId);
    if (!asks) this.asks.set(serverId, (asks = []));
    // Oldest first, so the expired ones are at the front.
    while (asks[0] && now - asks[0].at >= ASK_TIMEOUT_MS) asks.shift();
    return asks;
  }
}

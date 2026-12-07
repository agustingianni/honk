import type { WhoRow } from "./replies.ts";

/**
 * The replies you asked for on one connection, by kind and channel (its nameKey), so a
 * reply shows only when you asked for it. A Bouncer such as soju sends some of them
 * unasked: it forwards the first 324 and 329 of a channel to every client.
 *
 *   /topic #honk          ask("topic", "#honk")   its 331 or 332 is answered("topic", "#honk")
 *   /raw MODE #honk       ask("modes", "#honk")   its 324 is answered("modes", "#honk")
 *   /banlist              ask("bans", "#honk")    each 367 goes to collect, its 368 to take
 *   /umode                ask("modes", "goose")   its 221 is answered("modes", "goose")
 *   /whowas bob           ask("whowas", "bob")    each 314, 312 and 330 goes to collect, its 369 to take
 *   /who #honk            ask("who", "#honk")     its 315 is answered("who", "#honk")
 *   /names #honk          ask("names", "#honk")   its 366 is answered("names", "#honk")
 *   /setname Goose        ask("realname", "goose") its SETNAME echo is answered("realname", "goose")
 *
 * The name is a channel, a nick, a WHO mask such as "*.example.org", or for "realname"
 * the real name you asked for. The host folds it, so "#Honk" and "#honk" are one ask.
 *
 * Some replies have an optional follow-up: the 333 (who set the topic) after a 332, the
 * 329 (when the channel was made) after a 324. expectNext marks it, and the next numeric
 * of any kind ends it, since a server may send none (RFC 2812 has no 333).
 *
 * The rows of a WHO reply (352, or 354 for WHOX) come before its 315, which says which
 * WHO they answer: whoRow keeps each one, and whoEnd hands them over if you asked.
 */
export type AskedKind = "topic" | "modes" | "bans" | "excepts" | "invex" | "quiets" | "who" | "whowas" | "names" | "realname";

/** What AskedReplies needs from the server it belongs to. */
export interface AskedHost {
  /** The name folded with the server's casemapping: "#Honk" -> "#honk". */
  fold(name: string): string;
}

export class AskedReplies {
  /** By kind, then channel: the params of the replies gathered so far, for a list. */
  private readonly asked = new Map<AskedKind, Map<string, string[][]>>();
  /** The follow-up the next numeric may be, as "kind channel". */
  private next?: string;
  /** The follow-up the current numeric may be. */
  private current?: string;
  /** The rows of the WHO reply that is arriving, until its 315. */
  private whoRows: WhoRow[] = [];

  constructor(private readonly host: AskedHost) {}

  /** You asked for the `kind` reply of `channel`. */
  ask(kind: AskedKind, name: string): void {
    const channel = this.host.fold(name);
    let channels = this.asked.get(kind);
    if (!channels) this.asked.set(kind, (channels = new Map()));
    if (!channels.has(channel)) channels.set(channel, []);
  }

  /** Keeps the params of one entry of a list you asked for, such as a 367; drops it if you did not ask. */
  collect(kind: AskedKind, name: string, params: readonly string[]): void {
    this.asked.get(kind)?.get(this.host.fold(name))?.push([...params]);
  }

  /** The params collect() kept so far, if you asked for this list. The ask goes on. */
  kept(kind: AskedKind, name: string): readonly string[][] | undefined {
    return this.asked.get(kind)?.get(this.host.fold(name));
  }

  /** The params collect() kept, if you asked for this list. It ends the ask, as answered does. */
  take(kind: AskedKind, name: string): string[][] | undefined {
    const channel = this.host.fold(name);
    const channels = this.asked.get(kind);
    const kept = channels?.get(channel);
    channels?.delete(channel);
    return kept;
  }

  /** True if you asked for this reply. It ends the ask, so it is true once. */
  answered(kind: AskedKind, name: string): boolean {
    return this.asked.get(kind)?.delete(this.host.fold(name)) ?? false;
  }

  /** The reply that answered the ask may have a follow-up for `channel` next. */
  expectNext(kind: AskedKind, name: string): void {
    this.next = `${kind} ${this.host.fold(name)}`;
  }

  /** Call at the start of each numeric: it ends the wait for the follow-up. */
  numeric(): void {
    this.current = this.next;
    this.next = undefined;
  }

  /** True if the current numeric may be the `kind` follow-up of `channel`. */
  isNext(kind: AskedKind, name: string): boolean {
    return this.current === `${kind} ${this.host.fold(name)}`;
  }

  /** An error that names `channel` ends every ask for it. */
  failed(name: string): void {
    const channel = this.host.fold(name);
    for (const channels of this.asked.values()) channels.delete(channel);
  }

  /** One row of a WHO reply: a 352, or a 354 of the WHOX that honk sends after a join. */
  whoRow(row: WhoRow): void {
    this.whoRows.push(row);
  }

  /** The 315 that ends the WHO reply of `mask`: its rows, if you asked for it. */
  whoEnd(mask: string): WhoRow[] | undefined {
    const rows = this.whoRows;
    this.whoRows = [];
    return this.answered("who", mask) ? rows : undefined;
  }

  /** Forgets every ask: the connection that would answer is gone. */
  clear(): void {
    this.asked.clear();
    this.next = undefined;
    this.current = undefined;
    this.whoRows = [];
  }
}

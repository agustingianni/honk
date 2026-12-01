/**
 * The replies you asked for on one connection, by kind and channel (its nameKey), so a
 * reply shows only when you asked for it. A Bouncer such as soju sends some of them
 * unasked: it forwards the first 324 and 329 of a channel to every client.
 *
 *   /topic #honk          ask("topic", "#honk")   its 331 or 332 is answered("topic", "#honk")
 *   /raw MODE #honk       ask("modes", "#honk")   its 324 is answered("modes", "#honk")
 *   /who #honk            ask("who", "#honk")     its 315 is answered("who", "#honk")
 *   /whowas bob           ask("whowas", "bob")    its 369 is answered("whowas", "bob")
 *   /names #honk          ask("names", "#honk")   its 366 is answered("names", "#honk")
 *
 * The key is the channel's or the nick's nameKey, or a WHO mask such as "*.example.org".
 *
 * Some replies have an optional follow-up: the 333 (who set the topic) after a 332, the
 * 329 (when the channel was made) after a 324. expectNext marks it, and the next numeric
 * of any kind ends it, since a server may send none (RFC 2812 has no 333).
 */
export type AskedKind = "topic" | "modes" | "who" | "whowas" | "names";

export class AskedReplies {
  private readonly asked: Record<AskedKind, Set<string>> = {
    topic: new Set(),
    modes: new Set(),
    who: new Set(),
    whowas: new Set(),
    names: new Set(),
  };
  /** The follow-up the next numeric may be, as "kind channel". */
  private next?: string;
  /** The follow-up the current numeric may be. */
  private current?: string;

  /** You asked for the `kind` reply of `channel`. */
  ask(kind: AskedKind, channel: string): void {
    this.asked[kind].add(channel);
  }

  /** True if you asked for this reply. It ends the ask, so it is true once. */
  answered(kind: AskedKind, channel: string): boolean {
    return this.asked[kind].delete(channel);
  }

  /** The reply that answered the ask may have a follow-up for `channel` next. */
  expectNext(kind: AskedKind, channel: string): void {
    this.next = `${kind} ${channel}`;
  }

  /** Call at the start of each numeric: it ends the wait for the follow-up. */
  numeric(): void {
    this.current = this.next;
    this.next = undefined;
  }

  /** True if the current numeric may be the `kind` follow-up of `channel`. */
  isNext(kind: AskedKind, channel: string): boolean {
    return this.current === `${kind} ${channel}`;
  }

  /** An error that names `channel` ends every ask for it. */
  failed(channel: string): void {
    for (const channels of Object.values(this.asked)) channels.delete(channel);
  }

  /** Forgets every ask: the connection that would answer is gone. */
  clear(): void {
    for (const channels of Object.values(this.asked)) channels.clear();
    this.next = undefined;
    this.current = undefined;
  }
}

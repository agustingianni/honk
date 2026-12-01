import type { ModeListKind } from "./modeLists.ts";

/**
 * The replies you asked for on one connection, by kind and channel (its nameKey), so a
 * reply shows only when you asked for it. A Bouncer such as soju sends some of them
 * unasked: it forwards the first 324 and 329 of a channel to every client.
 *
 *   /topic #honk          ask("topic", "#honk")   its 331 or 332 is answered("topic", "#honk")
 *   /raw MODE #honk       ask("modes", "#honk")   its 324 is answered("modes", "#honk")
 *   /banlist              ask("bans", "#honk")    each 367 isAsked, its 368 is answered
 *
 * Some replies have an optional follow-up: the 333 (who set the topic) after a 332, the
 * 329 (when the channel was made) after a 324. expectNext marks it, and the next numeric
 * of any kind ends it, since a server may send none (RFC 2812 has no 333).
 */
export type AskedKind = "topic" | "modes" | ModeListKind;

export class AskedReplies {
  /** As "kind channel". */
  private readonly asked = new Set<string>();
  /** The follow-up the next numeric may be, as "kind channel". */
  private next?: string;
  /** The follow-up the current numeric may be. */
  private current?: string;

  /** You asked for the `kind` reply of `channel`. */
  ask(kind: AskedKind, channel: string): void {
    this.asked.add(`${kind} ${channel}`);
  }

  /** True while you wait for this reply: for the entries of a list, before its end. */
  isAsked(kind: AskedKind, channel: string): boolean {
    return this.asked.has(`${kind} ${channel}`);
  }

  /** True if you asked for this reply. It ends the ask, so it is true once. */
  answered(kind: AskedKind, channel: string): boolean {
    return this.asked.delete(`${kind} ${channel}`);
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
    for (const key of this.asked) {
      if (key.slice(key.indexOf(" ") + 1) === channel) this.asked.delete(key);
    }
  }

  /** Forgets every ask: the connection that would answer is gone. */
  clear(): void {
    this.asked.clear();
    this.next = undefined;
    this.current = undefined;
  }
}

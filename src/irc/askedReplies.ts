/**
 * The replies you asked for on one connection, by kind and channel (its nameKey), so a
 * reply shows only when you asked for it. A Bouncer such as soju sends some of them
 * unasked: it forwards the first 324 and 329 of a channel to every client.
 *
 *   /topic #honk          ask("topic", "#honk")   its 331 or 332 is answered("topic", "#honk")
 *   /raw MODE #honk       ask("modes", "#honk")   its 324 is answered("modes", "#honk")
 *
 * Some replies have an optional follow-up: the 333 (who set the topic) after a 332, the
 * 329 (when the channel was made) after a 324. expectNext marks it, and the next numeric
 * of any kind ends it, since a server may send none.
 */
export type AskedKind = "topic" | "modes";

/** The follow-up reply that may come next. */
export interface NextReply {
  kind: AskedKind;
  channel: string;
}

export class AskedReplies {
  private readonly asked = new Map<AskedKind, Set<string>>();
  private next?: NextReply;

  /** You asked for the `kind` reply of `channel`. */
  ask(kind: AskedKind, channel: string): void {
    let channels = this.asked.get(kind);
    if (!channels) this.asked.set(kind, (channels = new Set()));
    channels.add(channel);
  }

  /** True if you asked for this reply. It ends the ask, so it is true once. */
  answered(kind: AskedKind, channel: string): boolean {
    return this.asked.get(kind)?.delete(channel) ?? false;
  }

  /** The reply that answered the ask may have a follow-up for `channel` next. */
  expectNext(kind: AskedKind, channel: string): void {
    this.next = { kind, channel };
  }

  /** Call once for each numeric: the follow-up this numeric may be. It ends the wait. */
  takeNext(): NextReply | undefined {
    const next = this.next;
    this.next = undefined;
    return next;
  }

  /** An error that names `channel` ends every ask for it. */
  failed(channel: string): void {
    for (const channels of this.asked.values()) channels.delete(channel);
  }

  /** Forgets every ask: the connection that would answer is gone. */
  clear(): void {
    this.asked.clear();
    this.next = undefined;
  }
}

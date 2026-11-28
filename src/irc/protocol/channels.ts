/**
 * The channels honk is in, with their keys, so a reconnect can rejoin them with the
 * keys (#165). It also marks our JOINs that a Bouncer replays, so the manager doesn't
 * say "You joined" for a channel nobody saw us join (#51).
 *
 * Lines inside a History batch never change this: ergo's event-playback sends real
 * JOIN and MODE lines inside History.
 */

import { nickOf } from "./message.ts";
import type { ChannelJoin } from "./splitter.ts";
import { historyOf, type Incoming, type Line } from "./stream.ts";
import { RPL_CHANNELMODEIS } from "./view.ts";

export interface ModeChange {
  readonly add: boolean;
  readonly mode: string;
  readonly arg: string | undefined;
}

/**
 * Mode changes, from MODE params. `chanmodes` is ISUPPORT CHANMODES ("A,B,C,D") and
 * `prefixModes` the mode letters of PREFIX ("ov"). A and B always take an argument, C
 * only when set, D never:
 *
 *   parseModes(["+kl-o", "key", "10", "bob"], "beI,k,l,imnpst", "ov")
 *   -> [+k key, +l 10, -o bob]
 */
export function parseModes(args: readonly string[], chanmodes: string, prefixModes: string): ModeChange[] {
  const [a = "", b = "", c = ""] = chanmodes.split(",");
  const out: ModeChange[] = [];
  let next = 1;
  let add = true;
  for (const ch of args[0] ?? "") {
    if (ch === "+" || ch === "-") {
      add = ch === "+";
      continue;
    }
    const takes = a.includes(ch) || b.includes(ch) || prefixModes.includes(ch) || (add && c.includes(ch));
    out.push({ add, mode: ch, arg: takes ? args[next++] : undefined });
  }
  return out;
}

interface Joined {
  name: string;
  key: string | undefined;
}

export interface ChannelsContext {
  /** Our nick now. */
  me(): string;
  /** A name folded with the server's casemapping. */
  fold(name: string): string;
  chanmodes(): string;
  prefixModes(): string;
  /** True while a Bouncer replays our channels: every JOIN of ours is a replay then. */
  replaying(): boolean;
}

export class Channels {
  /** Channels we are in on this connection, by folded name. */
  private readonly joined = new Map<string, Joined>();
  /** Channels from an earlier connection that we have not joined again yet. */
  private readonly rejoin = new Map<string, Joined>();
  /** Keys given to join() whose JOIN echo has not come yet. */
  private readonly keys = new Map<string, string>();
  /** Our JOINs that a Bouncer replayed. */
  private readonly replays = new WeakSet<Line>();

  constructor(private readonly ctx: ChannelsContext) {}

  /**
   * A new connection: the server knows none of our channels now. They wait in the
   * rejoin list until their JOIN comes back.
   */
  newConnection(): void {
    for (const [k, j] of this.joined) this.rejoin.set(k, j);
    this.joined.clear();
    this.keys.clear();
  }

  expectKey(name: string, key: string): void {
    this.keys.set(this.ctx.fold(name), key);
  }

  /** The channels we are in on this connection. */
  list(): ChannelJoin[] {
    return toJoins(this.joined.values());
  }

  /** The channels to join again after a reconnect, with their keys. */
  toRejoin(): ChannelJoin[] {
    return toJoins(this.rejoin.values());
  }

  has(name: string): boolean {
    return this.joined.has(this.ctx.fold(name));
  }

  /** How many channels we are in whose name starts with one of `prefixes`. */
  countWith(prefixes: string): number {
    let n = 0;
    for (const j of this.joined.values()) if (prefixes.includes(j.name.charAt(0))) n++;
    return n;
  }

  /**
   * True when `line` is our JOIN that a Bouncer replayed: one during its replay (soju
   * on a fresh start), or one for a channel we are already in (ZNC after its upstream
   * reconnects).
   */
  isReplay(line: Line): boolean {
    return this.replays.has(line);
  }

  readonly onIncoming = (i: Incoming): void => {
    if (i.kind !== "line" || historyOf(i)) return;
    const m = i.msg;
    const me = this.ctx.fold(this.ctx.me());
    const mine = this.ctx.fold(nickOf(m)) === me;
    const ch = m.params[0] ?? "";
    switch (m.command) {
      case "JOIN":
        if (mine) {
          const k = this.ctx.fold(ch);
          if (this.joined.has(k) || this.ctx.replaying()) this.replays.add(i);
          const key = this.keys.get(k) ?? this.joined.get(k)?.key ?? this.rejoin.get(k)?.key;
          this.joined.set(k, { name: ch, key });
          this.keys.delete(k);
          this.rejoin.delete(k);
        }
        return;
      case "PART":
        if (mine) this.forget(ch);
        return;
      case "KICK":
        if (this.ctx.fold(m.params[1] ?? "") === me) this.forget(ch);
        return;
      case "MODE":
        return this.onModes(ch, m.params.slice(1));
      case RPL_CHANNELMODEIS:
        return this.onModes(m.params[1] ?? "", m.params.slice(2));
    }
  };

  private forget(name: string): void {
    const k = this.ctx.fold(name);
    this.joined.delete(k);
    this.rejoin.delete(k);
  }

  private onModes(channel: string, args: readonly string[]): void {
    const j = this.joined.get(this.ctx.fold(channel));
    if (!j) return;
    for (const c of parseModes(args, this.ctx.chanmodes(), this.ctx.prefixModes())) {
      if (c.mode !== "k") continue;
      // Some servers show the key to non-ops as "*": keep the one we know then.
      if (c.add && c.arg && c.arg !== "*") j.key = c.arg;
      if (!c.add) j.key = undefined;
    }
  }
}

function toJoins(joined: Iterable<Joined>): ChannelJoin[] {
  return [...joined].map((j) => (j.key === undefined ? { name: j.name } : { name: j.name, key: j.key }));
}

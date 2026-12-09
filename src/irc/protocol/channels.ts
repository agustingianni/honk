/**
 * The channels honk is in, with their keys, so a reconnect can rejoin them with the
 * keys (#165). It also marks our JOINs that a Bouncer replays, so the manager doesn't
 * say "You joined" for a channel nobody saw us join (#51).
 *
 * Lines inside a History batch never change this: ergo's event-playback sends real
 * JOIN and MODE lines inside History.
 */

import type { Isupport } from "./isupport.ts";
import { nickOf } from "./message.ts";
import { fitsJoin, type ChannelJoin } from "./splitter.ts";
import { historyOf, type Incoming, type Line } from "./stream.ts";

export interface ModeChange {
  readonly add: boolean;
  readonly mode: string;
  readonly arg: string | undefined;
}

/** "(qaohv)~&@%+" -> { modes: "qaohv", symbols: "~&@%+" }. The RFC default is "(ov)@+". */
export function parsePrefix(value: string): { modes: string; symbols: string } {
  const m = /^\(([^)]*)\)(.*)$/.exec(value);
  return m ? { modes: m[1]!, symbols: m[2]! } : { modes: "ov", symbols: "@+" };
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

interface ChannelsContext {
  /** Our nick now. */
  me(): string;
  readonly isupport: Isupport;
  /** True while a Bouncer replays our channels: every JOIN of ours is a replay then. */
  replaying(): boolean;
}


/** A channel join() did not send, and why. */
export interface RefusedJoin {
  readonly name: string;
  /** For a channel past CHANLIMIT: the limit for channels that start with one of `prefixes`. */
  readonly limit?: number;
  readonly prefixes?: string;
  /** For the user: "You are in 15 channels that start with #, the most this server allows." */
  readonly reason: string;
}

/**
 * How long after honk sends a JOIN on its own its echo still counts as honk's own. A
 * server answers in seconds, and through a slow link a rejoin of many channels may
 * take tens of seconds.
 */
const OWN_JOIN_TTL_MS = 60_000;

export class Channels {
  /** Channels we are in on this connection, by folded name. */
  private readonly joined = new Map<string, Joined>();
  /** Channels from an earlier connection that we have not joined again yet. */
  private readonly rejoin = new Map<string, Joined>();
  /**
   * Channels whose JOIN we sent on this connection, until its echo, with the key given.
   * Our PART echo keeps them: "/part #k" then "/join #k key" keeps the key. A join the
   * server refuses stays here until a new connection: that only costs one PART, whose
   * 442 shows nothing (see answersPart).
   */
  private readonly pending = new Map<string, string | undefined>();
  /** Our JOINs that a Bouncer replayed. */
  private readonly replays = new WeakSet<Line>();
  /**
   * Channels whose JOIN honk sent on its own (see sentJoins), with when the mark
   * expires: at the echo, a refusal, a new connection, or after OWN_JOIN_TTL_MS. The
   * limit covers a refusal this file does not know, such as 437 or FAIL JOIN, so a JOIN
   * the server makes for you much later is not taken for honk's own.
   */
  private readonly ownPending = new Map<string, number>();
  /** Echoes of the JOINs in ownPending. See isOwnJoin. */
  private readonly ownJoins = new WeakSet<Line>();
  /** The key of the channel each KICK of us removed, by the KICK line. See kickedKey. */
  private readonly kickKeys = new WeakMap<Line, string>();
  /**
   * Channels we sent PART for, until the server answers it: our PART echo, a KICK, a
   * 442 or 403, a new connection, or a join we send. A JOIN that comes first (of a /join sent before
   * the PART) does not put us in the channel.
   */
  private readonly parting = new Set<string>();
  /** The 442 and 403 replies that answered a PART of ours. See answersPart. */
  private readonly partAnswers = new WeakSet<Line>();

  constructor(private readonly ctx: ChannelsContext) {}

  /**
   * A new connection: the server knows none of our channels now. They wait in the
   * rejoin list until their JOIN comes back.
   */
  newConnection(): void {
    for (const [k, j] of this.joined) this.rejoin.set(k, j);
    this.joined.clear();
    this.pending.clear();
    this.ownPending.clear();
    this.parting.clear();
  }

  /**
   * The channels of a join that CHANLIMIT allows, and the ones the server would refuse
   * with 405. Call sentJoins for the allowed ones once they are sent.
   */
  admit(channels: readonly ChannelJoin[]): { sending: ChannelJoin[]; refused: RefusedJoin[] } {
    const sending: ChannelJoin[] = [];
    const refused: RefusedJoin[] = [];
    const counts = new Map<string, number>();
    for (const c of channels) {
      // A space, comma or line break would split the JOIN line, or add a command to it.
      if (!fitsJoin(c)) {
        refused.push({ name: c.name, reason: "A channel name or key can't hold a space, a comma or a line break." });
        continue;
      }
      const cap = this.isIn(c.name) ? undefined : this.ctx.isupport.chanlimit(c.name.charAt(0));
      if (cap && Number.isFinite(cap.limit)) {
        const n = counts.get(cap.prefixes) ?? this.countWith(cap.prefixes);
        if (n >= cap.limit) {
          const kinds = [...cap.prefixes].join(" or ");
          const reason = `You are in ${n} channels that start with ${kinds}, the most this server allows.`;
          refused.push({ name: c.name, limit: cap.limit, prefixes: cap.prefixes, reason });
          continue;
        }
        counts.set(cap.prefixes, n + 1);
      }
      const k = this.fold(c.name);
      // A JOIN sent after our PART: its echo puts us in, even if the PART gets no answer.
      this.parting.delete(k);
      sending.push(c);
    }
    return { sending, refused };
  }

  /** The channels we are in on this connection. */
  list(): ChannelJoin[] {
    return toJoins(this.joined.values());
  }

  /** The channels to join again after a reconnect, with their keys. */
  toRejoin(): ChannelJoin[] {
    return toJoins(this.rejoin.values());
  }

  private fold(name: string): string {
    return this.ctx.isupport.fold(name);
  }

  /**
   * True when we are in `name`, or its JOIN is on the way (also a rejoin after a
   * reconnect). A PART for it then has something to leave.
   */
  wantsIn(name: string): boolean {
    const k = this.fold(name);
    return this.joined.has(k) || this.pending.has(k);
  }

  /**
   * The JOINs of `channels` are sent. Their keys wait for the echo: see wantsIn. `own`:
   * honk sent them on its own, at login or to rejoin after a reconnect (see isOwnJoin).
   * A JOIN you asked for replaces that.
   */
  sentJoins(channels: readonly ChannelJoin[], own = false): void {
    for (const c of channels) {
      const k = this.fold(c.name);
      this.pending.set(k, c.key ?? this.pending.get(k));
      if (own) this.ownPending.set(k, Date.now() + OWN_JOIN_TTL_MS);
      else this.ownPending.delete(k);
    }
  }

  /** The key of `name`, a channel we are in, if it has one. */
  keyOf(name: string): string | undefined {
    return this.joined.get(this.fold(name))?.key;
  }

  /** True when we are in `name` on this connection, and have not sent PART for it. */
  isIn(name: string): boolean {
    return this.joined.has(this.fold(name));
  }

  /** How many channels we are in whose name starts with one of `prefixes`. */
  private countWith(prefixes: string): number {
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

  /**
   * True when `line` is the echo of a JOIN honk sent on its own: at login, or to rejoin
   * after a reconnect. Nobody asked for it, so it is no news.
   */
  isOwnJoin(line: Line): boolean {
    return this.ownJoins.has(line);
  }

  readonly onIncoming = (i: Incoming): void => {
    if (i.kind !== "line" || historyOf(i)) return;
    const m = i.msg;
    const ch = m.params[0] ?? "";
    switch (m.command) {
      case "JOIN":
        if (this.isMe(nickOf(m))) {
          const k = this.fold(ch);
          if (this.parting.has(k)) return;
          if (this.joined.has(k) || this.ctx.replaying()) this.replays.add(i);
          if (this.takeOwn(k)) this.ownJoins.add(i);
          const key = this.pending.get(k) ?? this.joined.get(k)?.key ?? this.rejoin.get(k)?.key;
          this.joined.set(k, { name: ch, key });
          this.pending.delete(k);
          this.rejoin.delete(k);
        }
        return;
      case "PART":
        if (this.isMe(nickOf(m))) this.forget(ch);
        return;
      case "KICK":
        if (this.isMe(m.params[1] ?? "")) {
          const key = this.joined.get(this.fold(ch))?.key;
          if (key !== undefined) this.kickKeys.set(i, key);
          this.forget(ch);
        }
        return;
      case "442": // ERR_NOTONCHANNEL
      case "403": // ERR_NOSUCHCHANNEL
        if (this.parting.delete(this.fold(m.params[1] ?? ""))) this.partAnswers.add(i);
        this.ownPending.delete(this.fold(m.params[1] ?? ""));
        return;
      // A refused JOIN: a later one of that channel is not honk's own.
      case "405": // ERR_TOOMANYCHANNELS
      case "471": // ERR_CHANNELISFULL
      case "473": // ERR_INVITEONLYCHAN
      case "474": // ERR_BANNEDFROMCHAN
      case "475": // ERR_BADCHANNELKEY
      case "477": // ERR_NEEDREGGEDNICK
      case "489": // ERR_SECUREONLYCHAN
        this.ownPending.delete(this.fold(m.params[1] ?? ""));
        return;
      case "470": {
        // ERR_LINKCHANNEL: the JOIN of params[1] lands in params[2].
        const to = m.params[2];
        const expires = this.ownPending.get(this.fold(m.params[1] ?? ""));
        this.ownPending.delete(this.fold(m.params[1] ?? ""));
        if (expires !== undefined && to && !this.isIn(to)) this.ownPending.set(this.fold(to), expires);
        return;
      }
      case "MODE":
        return this.onModes(ch, m.params.slice(1));
      case "RENAME": {
        const to = m.params[1] ?? "";
        if (!ch || !to) return;
        const fromKey = this.fold(ch);
        const j = this.joined.get(fromKey);
        if (!j) return;
        const toKey = this.fold(to);
        this.joined.delete(fromKey);
        this.joined.set(toKey, { name: to, key: j.key });
        this.rejoin.delete(toKey);
        return;
      }
      case "324": // RPL_CHANNELMODEIS
        return this.onModes(m.params[1] ?? "", m.params.slice(2));
    }
  };

  /** True (and forgets the mark) if honk sent the JOIN of channel key `k` on its own, and the mark has not expired. */
  private takeOwn(k: string): boolean {
    const expires = this.ownPending.get(k);
    this.ownPending.delete(k);
    return expires !== undefined && expires > Date.now();
  }

  /** Folds only for the commands that ask: most lines are PRIVMSG. */
  private isMe(nick: string): boolean {
    return this.fold(nick) === this.fold(this.ctx.me());
  }

  /**
   * You closed `name`: a reconnect does not join it again, even with no connection to
   * send PART on. Unlike our PART echo, this also drops a key whose JOIN is on the way.
   */
  leave(name: string): void {
    const k = this.forget(name);
    this.pending.delete(k);
  }

  /** We sent PART for `name`: like leave, and we are out of it until the server answers. */
  part(name: string): void {
    this.leave(name);
    this.parting.add(this.fold(name));
  }

  /** True when `line` is a 442 or 403 that answered a PART of ours. */
  answersPart(line: Line): boolean {
    return this.partAnswers.has(line);
  }

  /** The key of the channel that `line`, a KICK of us, removed us from, if it had one. */
  kickedKey(line: Line): string | undefined {
    return this.kickKeys.get(line);
  }

  /** Our PART or KICK: we are out of `name`. Returns its folded name. */
  private forget(name: string): string {
    const k = this.fold(name);
    this.parting.delete(k);
    this.ownPending.delete(k);
    this.joined.delete(k);
    this.rejoin.delete(k);
    return k;
  }

  private onModes(channel: string, args: readonly string[]): void {
    const j = this.joined.get(this.fold(channel));
    if (!j) return;
    for (const c of parseModes(args, this.ctx.isupport.chanmodes, this.ctx.isupport.prefixModes)) {
      if (c.mode !== "k") continue;
      // Some servers show the key to non-ops as "*": keep the one we know then.
      // Nor one a JOIN can't carry (MODE #c +k :a,b): the rejoin goes without it.
      if (c.add && c.arg && c.arg !== "*" && fitsJoin({ name: j.name, key: c.arg })) j.key = c.arg;
      if (!c.add) j.key = undefined;
    }
  }
}

function toJoins(joined: Iterable<Joined>): ChannelJoin[] {
  return [...joined].map((j) => (j.key === undefined ? { name: j.name } : { name: j.name, key: j.key }));
}

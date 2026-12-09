/**
 * IRCv3 MONITOR for the nicks of open DMs (#191). The server says when one of them goes
 * offline or comes back, and the DM shows it as an Event:
 *
 *   005 ... MONITOR=100
 *   honk -> MONITOR + dave,erin
 *   :srv 731 goose :dave               the first answer: nothing shows
 *   :srv 730 goose :dave!d@host        "dave is back online" in the dave DM
 *   :srv 731 goose :dave               "dave is offline"
 *
 * The first answer for a nick only says how things are, so it shows nothing, except
 * "dave is offline" for a DM that opened while connected: you opened it to write to
 * someone who is not there, or missed History opened it and the sender has left since.
 * A DM restored at startup, or sent again after a reconnect, shows nothing for its
 * first answer.
 *
 * When dave is in one of your channels, his QUIT or NICK there says what happened, and
 * a server may send the 731 before it. A nick change is no "offline", so the 731 waits
 * for the QUIT (see `quit`); a NICK renames the DM, and the old nick leaves the list.
 *
 * Without MONITOR in 005 (or with MONITOR=0), honk sends nothing. With MONITOR=N, the
 * first N open DMs are monitored and the rest are not; closing one makes room for the
 * next. Each connection starts with an empty list on the server, so `start` sends the
 * whole list again. A Bouncer such as ZNC may keep the list of an earlier connection, so
 * there `start` clears it first.
 *
 * The same list also holds your own nick while honk waits to take it back (#469, see
 * nickWatch.ts). It goes first, before the DMs, so a low MONITOR=N never
 * leaves it out. Each 731 for it is a change with `self`, also its first answer. Its
 * 730 shows nothing, unless a DM with that nick is open too.
 */

import { parseSource } from "./protocol/message.ts";
import { byteLength } from "./protocol/splitter.ts";

export type Presence = "online" | "offline";

export interface PresenceChange {
  readonly nick: string;
  readonly presence: Presence;
  /** Your own nick went offline: honk may take it back (#469). No DM shows it. */
  readonly self?: true;
}

/** The most bytes of nicks in one MONITOR line, well under the 512 of a whole line. */
const MAX_LIST_BYTES = 400;

/** Nicks joined with commas, in lists of at most MAX_LIST_BYTES. */
export function monitorLists(nicks: readonly string[]): string[] {
  const lists: string[] = [];
  let list = "";
  for (const nick of nicks) {
    if (list && byteLength(list) + 1 + byteLength(nick) > MAX_LIST_BYTES) {
      lists.push(list);
      list = "";
    }
    list = list ? `${list},${nick}` : nick;
  }
  if (list) lists.push(list);
  return lists;
}

/** A nick the server monitors for us, and what it said last. No `presence` until its first answer. */
interface Sent {
  readonly nick: string;
  presence?: Presence;
}

export class DmMonitor {
  /** The most nicks to monitor. Undefined while not monitoring: no MONITOR, or not ready. */
  private limit: number | undefined;
  /** The nicks the server monitors for us, by folded nick. */
  private readonly sent = new Map<string, Sent>();
  /** The open DMs at the last start or sync, folded. */
  private open = new Set<string>();
  /** DMs opened since `start`, whose first answer shows when it is "offline". */
  private readonly opened = new Set<string>();
  /** Nicks whose 731 waits for their QUIT in a channel you share. */
  private readonly quitting = new Set<string>();
  /** Nicks whose DM said "dave is offline", until a 730 says they are back. */
  private readonly toldOffline = new Set<string>();
  /** Your own nick, which honk waits to take back: first in the list. */
  private selfNick: string | undefined;
  /** The open DMs at the last start or sync, in sidebar order. */
  private dms: readonly string[] = [];

  /**
   * `send` sends one MONITOR line with these params. `shared` is true when a channel you
   * are in has the nick, so its QUIT or NICK will come there too.
   */
  constructor(
    private readonly send: (params: readonly string[]) => void,
    private readonly fold: (nick: string) => string,
    private readonly shared: (nick: string) => boolean,
  ) {}

  /** Your own nick, which honk waits to take back. Only while `active`. */
  get self(): string | undefined {
    return this.selfNick;
  }

  /** True between `start` on a server with MONITOR and the next `stop`. */
  get active(): boolean {
    return this.limit !== undefined;
  }

  /**
   * Registration is over. `limit` is the server's (Isupport.monitorLimit): undefined
   * without MONITOR. `nicks` are the open DMs, in sidebar order. `clear`: the server may
   * still hold an earlier list (a Bouncer). `self`: your own nick, to take back.
   */
  start(limit: number | undefined, nicks: readonly string[], clear = false, self?: string): void {
    this.stop();
    if (limit === undefined || !(limit > 0)) return;
    this.limit = limit;
    if (clear) this.send(["C"]);
    this.selfNick = self;
    this.open = new Set(nicks.map(this.fold));
    this.dms = nicks;
    this.update(limit);
  }

  /** honk no longer waits to take your nick back: it leaves the list, unless a DM needs it. */
  stopSelf(): void {
    if (this.selfNick === undefined) return;
    this.selfNick = undefined;
    if (this.limit !== undefined) this.update(this.limit);
  }

  /** The connection ended or starts over: the server forgets the list. */
  stop(): void {
    this.limit = undefined;
    this.selfNick = undefined;
    this.dms = [];
    this.sent.clear();
    this.open.clear();
    this.opened.clear();
    this.quitting.clear();
    this.toldOffline.clear();
  }

  /**
   * True when the DM of `nick` said "dave is offline" and no 730 came since. A 401 for a
   * message to dave would say the same again (see showNumericReply in manager.ts).
   */
  saidOffline(nick: string): boolean {
    return this.toldOffline.has(this.fold(nick));
  }

  /** The open DMs changed: one opened, closed, or renamed. */
  sync(nicks: readonly string[]): void {
    if (this.limit === undefined) return;
    const open = new Set(nicks.map(this.fold));
    for (const key of open) if (!this.open.has(key)) this.opened.add(key);
    this.open = open;
    this.dms = nicks;
    this.update(this.limit);
  }

  /**
   * 730 (online) or 731 (offline). `targets` is "dave!d@host,erin!e@host" or "dave,erin".
   * Returns the changes to show.
   */
  status(presence: Presence, targets: string): PresenceChange[] {
    const changes: PresenceChange[] = [];
    for (const target of targets.split(",")) {
      const nick = parseSource(target).name;
      const key = this.fold(nick);
      const sent = this.sent.get(key);
      if (!nick || !sent) continue;
      if (presence === "offline" && this.selfNick !== undefined && key === this.fold(this.selfNick)) {
        changes.push({ nick, presence, self: true });
      }
      const before = sent.presence;
      sent.presence = presence;
      const show = before === undefined ? presence === "offline" && this.opened.has(key) : before !== presence;
      this.opened.delete(key);
      this.quitting.delete(key);
      if (presence === "online") this.toldOffline.delete(key);
      // Your own nick, with no DM open for it.
      if (!show || !this.open.has(key)) continue;
      if (presence === "offline" && this.shared(nick)) this.quitting.add(key);
      else changes.push(this.told({ nick, presence }));
    }
    return changes;
  }

  /** `nick` quit in a channel you share. Returns the change to show, if its 731 came first. */
  quit(nick: string): PresenceChange | undefined {
    return this.quitting.delete(this.fold(nick)) ? this.told({ nick, presence: "offline" }) : undefined;
  }

  /** A change the DM shows: remembers an "offline" for `saidOffline`. */
  private told(change: PresenceChange): PresenceChange {
    if (change.presence === "offline") this.toldOffline.add(this.fold(change.nick));
    return change;
  }

  /**
   * 734: the server's list is full, and `targets` were not added. Until the next
   * connection, honk monitors no more nicks than the server took: a DM that closes makes
   * room for the next one.
   */
  listFull(targets: string): void {
    if (this.limit === undefined) return;
    for (const nick of targets.split(",")) this.sent.delete(this.fold(nick));
    this.limit = Math.min(this.limit, this.sent.size);
  }

  /** Sends MONITOR - for the nicks no longer wanted, and MONITOR + for the new ones. */
  private update(limit: number): void {
    const want = new Map<string, string>();
    const nicks = this.selfNick === undefined ? this.dms : [this.selfNick, ...this.dms];
    for (const nick of nicks) {
      if (want.size >= limit) break;
      want.set(this.fold(nick), nick);
    }
    const removed = [...this.sent].filter(([key]) => !want.has(key)).map(([key, { nick }]) => ({ key, nick }));
    const added = [...want].filter(([key]) => !this.sent.has(key));
    for (const { key } of removed) {
      this.sent.delete(key);
      this.quitting.delete(key);
      this.toldOffline.delete(key);
    }
    for (const [key, nick] of added) this.sent.set(key, { nick });
    for (const list of monitorLists(removed.map(({ nick }) => nick))) this.send(["-", list]);
    for (const list of monitorLists(added.map(([, nick]) => nick))) this.send(["+", list]);
  }
}

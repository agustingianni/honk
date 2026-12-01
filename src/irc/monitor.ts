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
 * "dave is offline" for a DM you opened while connected: you are about to write to
 * someone who is not there. A DM restored at startup, or sent again after a reconnect,
 * shows nothing for its first answer.
 *
 * Without MONITOR in 005, honk sends nothing. With MONITOR=N, the first N open DMs are
 * monitored and the rest are not; closing one makes room for the next. Each connection
 * starts with an empty list on the server, so `start` sends the whole list again.
 */

export type Presence = "online" | "offline";

export interface PresenceChange {
  readonly nick: string;
  readonly presence: Presence;
}

/** The most bytes of nicks in one MONITOR line, well under the 512 of a whole line. */
const MAX_LIST_BYTES = 400;

/** Nicks joined with commas, in lists of at most MAX_LIST_BYTES. */
export function monitorLists(nicks: readonly string[]): string[] {
  const lists: string[] = [];
  let list = "";
  for (const nick of nicks) {
    if (list && Buffer.byteLength(list) + 1 + Buffer.byteLength(nick) > MAX_LIST_BYTES) {
      lists.push(list);
      list = "";
    }
    list = list ? `${list},${nick}` : nick;
  }
  if (list) lists.push(list);
  return lists;
}

export class DmMonitor {
  /** The most nicks to monitor. Undefined while not monitoring: no MONITOR, or not ready. */
  private limit: number | undefined;
  /** The nicks the server monitors for us: folded nick -> nick as sent. */
  private readonly sent = new Map<string, string>();
  /** What the server said last about each sent nick. Missing until its first answer. */
  private readonly presence = new Map<string, Presence>();
  /** The open DMs at the last start or sync, folded. */
  private open = new Set<string>();
  /** DMs opened since `start`, whose first answer shows when it is "offline". */
  private readonly opened = new Set<string>();

  constructor(
    private readonly send: (sign: "+" | "-", list: string) => void,
    private readonly fold: (nick: string) => string,
  ) {}

  /**
   * Registration is over. `token` is the MONITOR value of 005: undefined when the
   * server has none, "" for no limit. `nicks` are the open DMs, in sidebar order.
   */
  start(token: string | undefined, nicks: readonly string[]): void {
    this.stop();
    if (token === undefined) return;
    const n = Number.parseInt(token, 10);
    this.limit = n > 0 ? n : Infinity;
    this.open = new Set(nicks.map(this.fold));
    this.update(nicks);
  }

  /** The connection ended or starts over: the server forgets the list. */
  stop(): void {
    this.limit = undefined;
    this.sent.clear();
    this.presence.clear();
    this.open.clear();
    this.opened.clear();
  }

  /** The open DMs changed: one opened, closed, or renamed. */
  sync(nicks: readonly string[]): void {
    if (this.limit === undefined) return;
    const open = new Set(nicks.map(this.fold));
    for (const key of open) if (!this.open.has(key)) this.opened.add(key);
    for (const key of this.opened) if (!open.has(key)) this.opened.delete(key);
    this.open = open;
    this.update(nicks);
  }

  /**
   * 730 (online) or 731 (offline). `targets` is "dave!d@host,erin!e@host" or "dave,erin".
   * Returns the changes to show.
   */
  status(presence: Presence, targets: string): PresenceChange[] {
    const changes: PresenceChange[] = [];
    for (const target of targets.split(",")) {
      const nick = target.split("!")[0] ?? "";
      const key = this.fold(nick);
      if (!nick || !this.sent.has(key)) continue;
      const before = this.presence.get(key);
      this.presence.set(key, presence);
      const show = before === undefined ? presence === "offline" && this.opened.has(key) : before !== presence;
      this.opened.delete(key);
      if (show) changes.push({ nick, presence });
    }
    return changes;
  }

  /**
   * 734: the server's list is full, and `targets` were not added. They stay out, and so
   * does every DM after them, until the next connection.
   */
  listFull(targets: string): void {
    if (this.limit === undefined) return;
    for (const nick of targets.split(",")) {
      const key = this.fold(nick);
      this.sent.delete(key);
      this.presence.delete(key);
    }
    this.limit = Math.min(this.limit, this.sent.size);
  }

  /** Sends MONITOR - for the nicks no longer wanted, and MONITOR + for the new ones. */
  private update(nicks: readonly string[]): void {
    const want = new Map<string, string>();
    for (const nick of nicks) {
      if (want.size >= (this.limit ?? 0)) break;
      want.set(this.fold(nick), nick);
    }
    const removed = [...this.sent].filter(([key]) => !want.has(key));
    const added = [...want].filter(([key]) => !this.sent.has(key));
    for (const [key] of removed) {
      this.sent.delete(key);
      this.presence.delete(key);
    }
    for (const [key, nick] of added) this.sent.set(key, nick);
    for (const list of monitorLists(removed.map(([, nick]) => nick))) this.send("-", list);
    for (const list of monitorLists(added.map(([, nick]) => nick))) this.send("+", list);
  }
}

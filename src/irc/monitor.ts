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
  /** Nicks whose 731 waits for their QUIT in a channel you share. */
  private readonly quitting = new Set<string>();

  /**
   * `send` sends one MONITOR line with these params. `shared` is true when a channel you
   * are in has the nick, so its QUIT or NICK will come there too.
   */
  constructor(
    private readonly send: (params: readonly string[]) => void,
    private readonly fold: (nick: string) => string,
    private readonly shared: (nick: string) => boolean,
  ) {}

  /**
   * Registration is over. `token` is the MONITOR value of 005: undefined when the
   * server has none, "" for no limit. `nicks` are the open DMs, in sidebar order.
   * `clear`: the server may still hold an earlier list (a Bouncer).
   */
  start(token: string | undefined, nicks: readonly string[], clear = false): void {
    this.stop();
    if (token === undefined) return;
    const limit = token === "" ? Infinity : Number.parseInt(token, 10);
    if (!(limit > 0)) return;
    this.limit = limit;
    if (clear) this.send(["C"]);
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
    this.quitting.clear();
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
      this.quitting.delete(key);
      if (!show) continue;
      if (presence === "offline" && this.shared(nick)) this.quitting.add(key);
      else changes.push({ nick, presence });
    }
    return changes;
  }

  /** `nick` quit in a channel you share. Returns the change to show, if its 731 came first. */
  quit(nick: string): PresenceChange | undefined {
    return this.quitting.delete(this.fold(nick)) ? { nick, presence: "offline" } : undefined;
  }

  /**
   * 734: the server's list is full, and `targets` were not added. Until the next
   * connection, honk monitors no more nicks than the server took: a DM that closes makes
   * room for the next one.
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
      this.quitting.delete(key);
    }
    for (const [key, nick] of added) this.sent.set(key, nick);
    for (const list of monitorLists(removed.map(([, nick]) => nick))) this.send(["-", list]);
    for (const list of monitorLists(added.map(([, nick]) => nick))) this.send(["+", list]);
  }
}

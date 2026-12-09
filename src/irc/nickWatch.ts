/**
 * MONITOR for one connection: the nicks of open DMs (#191), and your own nick while honk
 * waits to take it back (#469). DmMonitor in monitor.ts keeps the list; NickWatch answers
 * the server and takes the nick back:
 *
 *   :srv 433 * goose :Nickname is in use      at login: goose is taken (`refusedAtLogin`)
 *   honk -> MONITOR + goose,dave              registration is over (`start`)
 *   :srv 731 goose_ :dave                     "dave is offline" in the dave DM, if it shows
 *   :srv 731 goose_ :goose                    honk -> NICK goose
 *   :srv 433 goose_ goose :in use             someone took it first: nothing shows
 *   :srv 731 goose_ :goose                    honk -> NICK goose again
 *   :goose_ NICK goose                        "You are goose again." (`stopRegain`)
 *
 * The server sends these numerics at any time, so the manager looks them up before its
 * bookkeeping of asked replies (see onNumericLine in manager.ts).
 *
 * A NickWatch lives as long as its connection: one Session, across automatic
 * reconnects. It gets what it needs from the manager through NickWatchHost.
 */

import { DmMonitor, type Presence, type PresenceChange } from "./monitor.ts";
import type { NumericHandlers } from "./numericTable.ts";
import type { Session } from "./protocol/index.ts";

/**
 * Numerics that refuse a NICK after login: invalid (432), in use (433), banned in a
 * channel (435, 447), collision (436), held (437), too fast (438). honk's own NICK to
 * take your nick back shows none of them (#469).
 */
const NICK_REFUSALS = ["432", "433", "435", "436", "437", "438", "447"];

/** What NickWatch needs from the manager, for its server. */
export interface NickWatchHost {
  /** The nick as the server compares nicks: see nameKey. */
  fold(nick: string): string;
  /** True when a channel you are in has the nick, so its QUIT or NICK will come there too. */
  shared(nick: string): boolean;
  /** The nicks of the open DMs, in sidebar order. */
  openDms(): string[];
  /** The config does not say "regainNick": false. */
  regainWanted(): boolean;
  /** "dave is offline" or "dave is back online" in the dave DM. */
  showPresence(change: PresenceChange): void;
}

export class NickWatch {
  /** At this login the server refused the configured nick as taken (433, 436, 437). */
  private nickTaken?: string;
  /** honk sent NICK to take `monitor.self` back (#469), and its answer has not come. */
  private regainAsked = false;

  /** It sends MONITOR and NICK on `session` itself. */
  constructor(
    private readonly session: Session,
    private readonly host: NickWatchHost,
  ) {}

  /** MONITOR for the nicks of open DMs, and for your own nick to take back (`self`). See monitor.ts. */
  private readonly monitor = new DmMonitor(
    (params) => this.session.send("MONITOR", params),
    (nick) => this.host.fold(nick),
    (nick) => this.host.shared(nick),
  );

  /** The numerics of MONITOR and of a refused regain, for the manager's first lookup table. */
  readonly numerics: NumericHandlers = {
    // MONITOR: a DM's nick, or your own nick to take back, is online, offline, or did not
    // fit in the list (args[1]).
    "730": (args) => this.status("online", args),
    "731": (args) => this.status("offline", args),
    "734": (args) => {
      this.monitor.listFull(args[1] ?? "");
      return true;
    },
    // honk's own NICK to take your nick back was refused, such as when someone took it
    // first. Nothing shows, and the next 731 tries again.
    // A typed /nick ends the wait, so this refusal answers honk's NICK.
    ...Object.fromEntries(NICK_REFUSALS.map((code) => [code, () => this.refused()])),
  };

  /** At login, the server refused the configured nick as taken: honk may take it back later. */
  refusedAtLogin(nick: string): void {
    this.nickTaken = nick;
  }

  /** A new login starts: the nick it refuses, if any, is the one to watch. */
  startLogin(): void {
    this.nickTaken = undefined;
  }

  /** A new link, or none: the server's MONITOR list is gone. `start` sends it again. */
  stop(): void {
    this.monitor.stop();
    this.regainAsked = false;
  }

  /**
   * MONITOR for the open DMs, and for your own nick when the server refused it at this
   * login (#469): when it goes offline, such as your ghost timing out, honk takes it back.
   * Not behind a Bouncer, which keeps your nick on the Network itself, nor with
   * "regainNick": false.
   */
  start(): void {
    const { session } = this;
    // An onConnect line, such as a /nick or a NickServ REGAIN, may have changed the nick by now.
    const taken = this.nickTaken;
    const self =
      taken !== undefined &&
      !this.same(session.nick, taken) &&
      !session.isBouncer &&
      this.host.regainWanted()
        ? taken
        : undefined;
    this.monitor.start(session.isupport.monitorLimit, this.host.openDms(), session.isBouncer, self);
    this.regainAsked = false;
  }

  /**
   * Your nick changed to `to`, or you typed /nick: honk stops waiting to take the nick
   * back, and MONITOR drops it. Returns the line for *status when honk's own NICK got it.
   */
  stopRegain(to?: string): string | undefined {
    // Also before "ready": a /nick in onConnect means honk never starts.
    this.nickTaken = undefined;
    const nick = this.monitor.self;
    if (nick === undefined) return undefined;
    const asked = this.regainAsked;
    this.regainAsked = false;
    this.monitor.stopSelf();
    return asked && this.same(to, nick) ? `You are ${to} again.` : undefined;
  }

  /** The DM of `nick` said "dave is offline", and no 730 came since. See DmMonitor.saidOffline. */
  saidOffline(nick: string): boolean {
    return this.monitor.saidOffline(nick);
  }

  /** The nick honk waits to take back (#469), or undefined when it waits for none. */
  regaining(): string | undefined {
    return this.monitor.self;
  }

  /** The open DMs changed: MONITOR follows them. */
  sync(): void {
    if (this.monitor.active) this.monitor.sync(this.host.openDms());
  }

  /** `nick` quit in a channel you share. A 731 that came before this QUIT waited for it. See monitor.ts. */
  quit(nick: string): void {
    const offline = this.monitor.quit(nick);
    if (offline) this.host.showPresence(offline);
  }

  /** True when the server sees `a` and `b` as one nick. See sameNick. */
  private same(a: string | undefined, b: string | undefined): boolean {
    return a !== undefined && b !== undefined && this.host.fold(a) === this.host.fold(b);
  }

  /** 730 (online) or 731 (offline). */
  private status(presence: Presence, args: readonly string[]): true {
    const changes = this.monitor.status(presence, args[0] ?? "");
    for (const change of changes) {
      if (change.self) this.regain();
      else this.host.showPresence(change);
    }
    return true;
  }

  /** A NICK was refused: true when it was honk's NICK to take your nick back. */
  private refused(): boolean {
    if (!this.regainAsked) return false;
    this.regainAsked = false;
    return true;
  }

  /**
   * MONITOR says the nick honk waits to take back went offline (731): honk sends NICK
   * for it once. If someone else takes it first, the next 731 tries again, so two
   * clients that want one nick never take it back and forth.
   */
  private regain(): void {
    const nick = this.monitor.self;
    // A NICK went out already: its answer says if it worked.
    if (nick === undefined || this.regainAsked) return;
    this.regainAsked = true;
    this.session.send("NICK", [nick]);
  }
}

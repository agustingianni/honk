/**
 * Joins: what honk remembers about the channels you join and leave, between a /join,
 * a /part, a /cycle, a kick and a reconnect.
 *
 *   /join #honk    -> asked: its JOIN moves the view there, and its topic shows
 *   /part #honk    -> left: a reconnect does not join it again
 *   KICK #honk     -> its key is kept, for the /join back
 *   /cycle #honk   -> a refused JOIN counts as a kick
 *   auto-join      -> its JOIN says no "You joined": a restart or a reconnect is no news
 *   /join 0        -> each PART that follows counts as a /part
 *
 * Each server has its own Joins, so nothing here takes a server id, and it folds the
 * channel names it gets itself. Joins gets what it needs from the manager through
 * JoinsHost.
 */

/**
 * How long a /join waits for the server's JOIN before it no longer takes focus. Join
 * errors and forwards end the request early; this limit covers a server that never answers.
 */
const ASKED_JOIN_TTL_MS = 30_000;

/** What Joins needs from the manager, for its server. */
export interface JoinsHost {
  /** The key of a channel name, in the server's casemapping (see nameKey). */
  fold(name: string): string;
}

export class Joins {
  /**
   * Channels you closed in this run, by key, with their names. A reconnect joins the
   * config's channels again, but not these, and a Bouncer's replay of one is parted. A
   * /join of one, or a JOIN the server makes for you, ends that.
   */
  private left = new Map<string, string>();
  /**
   * Keys honk joins with, by channel key, for channels it is not in yet: the key of a
   * channel you were kicked from, for a /join back, or the key in an irc:// link
   * (#319), with the channel's name, to key it again when the casemapping changes.
   * Only for this run: a key is never saved. Once in, the Session keeps it.
   */
  private keys = new Map<string, { name: string; key: string }>();
  /**
   * Channels you /cycle, until the server answers the JOIN: their PART keeps the buffer
   * open, and a refused JOIN marks it as left.
   */
  private readonly cycling = new Set<string>();
  /**
   * Channels you joined with /join, from their JOIN to their 366, so the topic that
   * comes with the JOIN shows. A Bouncer's or a reconnect's join keeps it in the header
   * only.
   */
  private readonly topicOnJoin = new Set<string>();
  /**
   * True from a /join 0 until your next JOIN: each PART of yours that the server sends
   * marks that channel left, as /part does.
   */
  private leavingAll = false;
  /** The channels you ran /join for, by key, with when the request expires. */
  private readonly asked = new Map<string, number>();
  /**
   * Channels honk joins on its own, by key, until their JOIN: the config's channels and
   * the open ones at startup, and the rejoin after a reconnect. Each login starts it again.
   */
  private readonly auto = new Set<string>();

  constructor(private readonly host: JoinsHost) {}

  /**
   * Honk joins `channels` on its own: their JOINs are "auto" (see joined). A new
   * `login` forgets the channels of the login before whose JOIN never came. A reload
   * of the config adds to them: the rejoin of this login may still be on its way.
   */
  autoJoining(channels: readonly string[], login: boolean): void {
    if (login) this.auto.clear();
    for (const name of channels) this.auto.add(this.host.fold(name));
  }

  /** You ran /join for `channel`: its JOIN moves the view there, and you want it back. */
  ask(channel: string): void {
    const key = this.host.fold(channel);
    this.asked.set(key, Date.now() + ASKED_JOIN_TTL_MS);
    this.auto.delete(key);
    // You want it back: its JOIN opens the buffer, and a reconnect rejoins it.
    this.left.delete(key);
  }

  /** True (and forgets the request) if you ran /join for `channel` and it hasn't expired. */
  takeAsked(channel: string): boolean {
    const key = this.host.fold(channel);
    const expires = this.asked.get(key);
    this.asked.delete(key);
    return expires !== undefined && expires > Date.now();
  }

  /**
   * Your JOIN of `channel` came. "part" for a channel you closed that a Bouncer replays:
   * the manager leaves it now. "asked" for one you ran /join for, whose topic then
   * shows (see endTopicWait). "auto" for one honk joined on its own (see autoJoining):
   * it gets no "You joined" Line. Else "joined": the server put you in it.
   */
  joined(channel: string, replayed: boolean): "part" | "asked" | "auto" | "joined" {
    // A JOIN after a /join 0: the PARTs it sent came before.
    this.leavingAll = false;
    const key = this.host.fold(channel);
    this.cycling.delete(key);
    if (this.left.has(key)) {
      // A Bouncer kept you in a channel you closed while it was down: leave it now.
      if (replayed) return "part";
      // The server put you in it (or another client of yours on a Bouncer did): it is open again.
      this.left.delete(key);
    }
    this.keys.delete(key);
    const auto = this.auto.delete(key);
    if (!this.takeAsked(channel)) return auto ? "auto" : "joined";
    this.topicOnJoin.add(key);
    return "asked";
  }

  /**
   * Ends the wait for the topic of a /join of `channel`: true if it was waiting, and the
   * topic shows. Its topic came (331, 332), or its NAMES ended (366): a server sends no
   * 331 for a channel with no topic, so the 366 ends the wait.
   */
  endTopicWait(channel: string): boolean {
    return this.topicOnJoin.delete(this.host.fold(channel));
  }

  /** You closed `channel`: a reconnect does not join it again, and a /join on the way no longer moves the view. */
  markLeft(channel: string): void {
    const key = this.host.fold(channel);
    this.left.set(key, channel);
    this.asked.delete(key);
    this.auto.delete(key);
    this.keys.delete(key);
  }

  /** True if you closed `channel` in this run. */
  isLeft(channel: string): boolean {
    return this.left.has(this.host.fold(channel));
  }

  /** You are in `channel` again, though you closed it before: the server renamed another channel to it. */
  forgetLeft(channel: string): void {
    this.left.delete(this.host.fold(channel));
  }

  /** /join 0: each PART of yours until the next JOIN counts as a /part (see parted). */
  leaveAll(): void {
    this.leavingAll = true;
  }

  /** The server parted you from `channel`, and its buffer closes. After a /join 0, it is left. */
  parted(channel: string): void {
    if (this.leavingAll) this.markLeft(channel);
  }

  /** You /cycle `channel` with `key`: until its JOIN, a refused JOIN counts as a kick. */
  cycle(channel: string, key: string | undefined): void {
    this.cycling.add(this.host.fold(channel));
    if (key !== undefined) this.useKey(channel, key);
  }

  /** True while the JOIN of your /cycle of `channel` has not come. */
  isCycling(channel: string): boolean {
    return this.cycling.has(this.host.fold(channel));
  }

  /** You were kicked from `channel`: keep `key` for the /join back. Kept here, not in the Session: a new Session (a changed config) starts empty. */
  kicked(channel: string, key: string | undefined): void {
    const folded = this.host.fold(channel);
    this.cycling.delete(folded);
    if (key !== undefined) this.useKey(channel, key);
    else this.keys.delete(folded);
  }

  /** Joins `channel` with `key` until honk is in it (#319). */
  useKey(channel: string, key: string): void {
    this.keys.set(this.host.fold(channel), { name: channel, key });
  }

  /** The key honk joins `channel` with, if it has one. */
  key(channel: string): string | undefined {
    return this.keys.get(this.host.fold(channel))?.key;
  }

  /**
   * The casemapping changed: fold the names of the closed channels and the keys again.
   * They keep their names for this, as a key folded with rfc1459 no longer says whether
   * the name had "[" or "{".
   */
  refold(): void {
    this.left = new Map([...this.left.values()].map((name) => [this.host.fold(name), name]));
    this.keys = new Map([...this.keys.values()].map((k) => [this.host.fold(k.name), k]));
  }

  /**
   * Forgets the requests waiting for a JOIN: the /join requests, the /cycles and the
   * topics on join. The connection that would answer is gone, or the names in the
   * answers may no longer match after a new casemapping.
   */
  forgetRequests(): void {
    this.cycling.clear();
    this.topicOnJoin.clear();
    this.asked.clear();
  }
}

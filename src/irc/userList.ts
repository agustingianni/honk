/**
 * The users of each channel on one connection, as honk shows them in the user list.
 *
 * Each channel is a Map keyed by the nick's nameKey, and an index maps each nick to
 * its channels. So a QUIT or a NICK touches only the channels of that nick, not every
 * user of every channel: a netsplit of 2000 QUITs in a channel of 5000 used to freeze
 * honk for 17 s (#204). A channel's sorted list is made only when the screen asks for
 * it, once per change, not once per line.
 *
 *   353 goose = #honk :@alice +bob carol     (NAMES, kept until 366)
 *   366 goose #honk :End of /NAMES list.     -> #honk: alice (@), bob (+), carol
 *   :bob!b@h QUIT :bye                       -> #honk: alice (@), carol
 *
 * A change heard while a NAMES reply is open is replayed on top of it at the 366, since
 * the reply may be older (#543): a JOIN of dave before the 366 keeps dave in the list.
 *
 * The order on screen: people before bots (#378), so the user list can put the bots
 * under their own header (see firstBot). Then the highest mode first (in PREFIX order:
 * ~ & @ % +), then the nick without case, as the server folds it (#187).
 */

import type { NickEntry } from "../types.ts";
import { parseModes, parsePrefix } from "./protocol/channels.ts";

/**
 * The index of the first bot in a user list sorted by UserLists, or its length when
 * it has none. The bots come last, so this walks only over them: the title bar asks
 * on every keystroke.
 *
 *   firstBot([alice, goose, ci (bot)]) -> 2
 */
export function firstBot(users: readonly { bot?: boolean }[]): number {
  let i = users.length;
  while (i > 0 && users[i - 1]!.bot) i--;
  return i;
}

interface Member {
  nick: string;
  /** The prefix symbols this user has, such as "@+". In any order. */
  prefixes: string;
  /** The host of "nick!user@host", once a line from the nick or NAMES showed it. For /ban. */
  host?: string;
}

/** What the user lists need to know about the server, read when they need it. */
export interface UserListServer {
  /** A nick or channel name folded with the server's casemapping. See nameKey. */
  fold(name: string): string;
  /** ISUPPORT PREFIX, such as "(ov)@+". */
  prefix(): string;
  /** ISUPPORT CHANMODES, such as "beI,k,l,imnpst". */
  chanmodes(): string;
}

/** Every rank `entry` has, such as "@+": its `ranks`, or its one `prefix`. ranksOf({ prefix: "@", nick: "bob" }) -> "@". */
export function ranksOf(entry: NickEntry): string {
  return entry.ranks ?? entry.prefix;
}

/** Moves the value of `from` in `map`, if it has one, to `to`. */
function moveKey<V>(map: Map<string, V>, from: string, to: string): void {
  const value = map.get(from);
  if (value === undefined) return;
  map.delete(from);
  map.set(to, value);
}

/** A change to a channel's users, kept while its NAMES reply is open. */
type Change =
  | { kind: "join" | "leave"; nick: string }
  | { kind: "rename"; from: string; to: string }
  | { kind: "mode"; args: readonly string[] };

export class UserLists {
  /** Channel key -> its members by nick key. */
  private readonly channels = new Map<string, Map<string, Member>>();
  /** Nick key -> the keys of the channels that nick is in. */
  private readonly nicks = new Map<string, Set<string>>();
  /** NAMES replies (353) that wait for their 366, by channel key. */
  private readonly names = new Map<string, Map<string, Member>>();
  /**
   * The changes to each channel whose NAMES reply is open, in order, by channel key.
   * The 366 replaces the list with the reply, then replays them (#543). See openNames.
   */
  private readonly kept = new Map<string, Change[]>();
  /** Channel keys whose sorted list must be made again. */
  private readonly dirty = new Set<string>();
  /** The sorted list of each channel, as last made. */
  private readonly sorted = new Map<string, NickEntry[]>();
  /**
   * The nick keys of bots: a line from them had the `bot` tag, or 335 said so (#378).
   * Only nicks in a channel with you: honk hears their QUIT, and drops the mark when
   * they leave the last one. A NICK moves it.
   */
  private readonly bots = new Set<string>();
  /**
   * The nick keys of users who are away: an AWAY said so (away-notify), or a WHO reply.
   * Kept as the bots are: only nicks in a channel with you, moved by a NICK.
   */
  private readonly away = new Set<string>();

  constructor(private readonly server: UserListServer) {}

  /** The channels `nick` is in, as channel keys. */
  channelsOf(nick: string): string[] {
    return [...(this.nicks.get(this.server.fold(nick)) ?? [])];
  }

  /** True if `nick` is in `channel`. */
  has(channel: string, nick: string): boolean {
    return this.channels.get(this.server.fold(channel))?.has(this.server.fold(nick)) === true;
  }

  /**
   * Your own JOIN of `channel`: its NAMES reply is open until the 366. The JOINs, PARTs,
   * KICKs, QUITs, NICKs and prefix MODEs heard until then are kept, and replayed on top
   * of the reply, which may be older than they are (#543).
   *
   * Only the 366, forget or clear closes it, so a JOIN must bring a NAMES reply. It does
   * while honk does not ask for the no-implicit-names cap.
   */
  openNames(channel: string): void {
    const key = this.server.fold(channel);
    if (!this.kept.has(key)) this.kept.set(key, []);
  }

  /** 353: "= #honk :@alice +bob carol!c@host". Kept until the 366 for the channel. */
  namesReply(channel: string, text: string): void {
    const key = this.server.fold(channel);
    let list = this.names.get(key);
    if (!list) {
      this.names.set(key, (list = new Map()));
      // A /names you typed: the reply is open from its first 353. The reply to your
      // own JOIN is open already: Membership.join called openNames.
      this.openNames(channel);
    }
    const { symbols } = parsePrefix(this.server.prefix());
    for (const word of text.split(" ")) {
      let i = 0;
      while (i < word.length && symbols.includes(word[i]!)) i++;
      const rest = word.slice(i);
      // userhost-in-names: "nick!user@host".
      const bang = rest.indexOf("!");
      const nick = bang === -1 ? rest : rest.slice(0, bang);
      if (!nick) continue;
      const m: Member = { nick, prefixes: word.slice(0, i) };
      const at = rest.indexOf("@");
      if (at !== -1 && at < rest.length - 1) m.host = rest.slice(at + 1);
      list.set(this.server.fold(nick), m);
    }
  }

  /**
   * 366: the NAMES reply is complete, and replaces what honk had for the channel.
   * `asked`: you typed /names, so the reply comes back sorted, to show. The reply for a
   * channel honk is not in (/names #other) is not kept: honk would never hear who leaves.
   */
  endOfNames(channel: string, asked = false): NickEntry[] {
    const key = this.server.fold(channel);
    const list = this.names.get(key);
    const kept = this.kept.get(key) ?? [];
    this.kept.delete(key);
    if (!list) return [];
    this.names.delete(key);
    if (asked && !this.channels.has(key)) return this.sort(list);
    // A host honk saw before stays, for a NAMES without userhost-in-names.
    const old = this.channels.get(key);
    if (old) for (const [nickKey, m] of list) m.host ??= old.get(nickKey)?.host;
    this.dropMembers(key);
    this.channels.set(key, list);
    for (const nickKey of list.keys()) this.index(nickKey, key);
    for (const change of kept) this.replay(key, list, change);
    for (const marks of [this.bots, this.away]) for (const nickKey of marks) this.dropMarksIfGone(nickKey);
    this.dirty.add(key);
    // After the replay, so the reply you see matches the list.
    return asked ? this.sort(list) : [];
  }

  join(channel: string, nick: string): void {
    const key = this.server.fold(channel);
    this.kept.get(key)?.push({ kind: "join", nick });
    let list = this.channels.get(key);
    if (!list) this.channels.set(key, (list = new Map()));
    const nickKey = this.server.fold(nick);
    list.set(nickKey, { nick, prefixes: "" });
    this.index(nickKey, key);
    this.dirty.add(key);
  }

  /**
   * A line from `source`, such as "alice!a@example.org": honk now knows alice's host,
   * in each channel she is in. A server name, or a nick in none of them, changes nothing.
   */
  seen(source: string | undefined): void {
    // As nickOf, without parseSource's object: this runs for each line.
    const at = source?.indexOf("@") ?? -1;
    if (source === undefined || at === -1) return;
    const bang = source.indexOf("!");
    const nickKey = this.server.fold(source.slice(0, bang !== -1 && bang < at ? bang : at));
    if (this.nicks.has(nickKey)) this.putHost(nickKey, source.slice(at + 1));
  }

  /**
   * `nick` is a bot: its line had the `bot` tag, or 335 said so. Its rows get the mark.
   * A nick in none of your channels is not kept: honk would not hear it quit, and a
   * person could take the nick.
   */
  markBot(nick: string): void {
    const nickKey = this.server.fold(nick);
    if (this.bots.has(nickKey) || !this.nicks.has(nickKey)) return;
    this.bots.add(nickKey);
    for (const key of this.nicks.get(nickKey) ?? []) this.dirty.add(key);
  }

  /** `nick` went away, or came back. A nick in none of your channels is not kept. */
  setAway(nick: string, away: boolean): void {
    const nickKey = this.server.fold(nick);
    if (away === this.away.has(nickKey) || (away && !this.nicks.has(nickKey))) return;
    if (away) this.away.add(nickKey);
    else this.away.delete(nickKey);
    for (const key of this.nicks.get(nickKey) ?? []) this.dirty.add(key);
  }

  /** True if markBot marked `nick`, and it has not quit or changed nick since. */
  isBot(nick: string): boolean {
    return this.bots.has(this.server.fold(nick));
  }

  /** CHGHOST: `nick` has a new host. */
  setHost(nick: string, host: string): void {
    this.putHost(this.server.fold(nick), host);
  }

  /** The host of `nick` from seen() or NAMES, or undefined when honk does not know it. */
  hostOf(nick: string): string | undefined {
    const nickKey = this.server.fold(nick);
    for (const key of this.nicks.get(nickKey) ?? []) {
      const host = this.channels.get(key)?.get(nickKey)?.host;
      if (host) return host;
    }
    return undefined;
  }

  /** A PART or KICK of someone else. */
  leave(channel: string, nick: string): void {
    const key = this.server.fold(channel);
    this.kept.get(key)?.push({ kind: "leave", nick });
    const nickKey = this.server.fold(nick);
    if (!this.channels.get(key)?.delete(nickKey)) return;
    this.unindex(nickKey, key);
    this.dropMarksIfGone(nickKey);
    this.dirty.add(key);
  }

  /**
   * We left the channel (a PART or a kick): its list goes. It comes out of takeChanged
   * once more, empty, so a channel that stays open (after a kick) drops its users.
   */
  forget(channel: string): void {
    const key = this.server.fold(channel);
    const members = [...(this.channels.get(key)?.keys() ?? [])];
    this.dropMembers(key);
    for (const nickKey of members) this.dropMarksIfGone(nickKey);
    this.channels.delete(key);
    this.names.delete(key);
    this.kept.delete(key);
    this.sorted.delete(key);
    this.dirty.add(key);
  }

  /** A QUIT. Returns the keys of the channels the nick was in. */
  quit(nick: string): string[] {
    const nickKey = this.server.fold(nick);
    // Honk can't tell yet if the nick was in a channel whose NAMES reply is open.
    for (const changes of this.kept.values()) changes.push({ kind: "leave", nick });
    const chans = [...(this.nicks.get(nickKey) ?? [])];
    for (const key of chans) {
      this.channels.get(key)?.delete(nickKey);
      this.dirty.add(key);
    }
    this.nicks.delete(nickKey);
    for (const marks of [this.bots, this.away]) marks.delete(nickKey);
    return chans;
  }

  /** A NICK. Returns the keys of the channels the nick is in. */
  rename(from: string, to: string): string[] {
    const fromKey = this.server.fold(from);
    const toKey = this.server.fold(to);
    for (const changes of this.kept.values()) changes.push({ kind: "rename", from, to });
    const chans = [...(this.nicks.get(fromKey) ?? [])];
    for (const key of chans) {
      const list = this.channels.get(key);
      const m = list?.get(fromKey);
      if (!list || !m) continue;
      list.delete(fromKey);
      list.set(toKey, { ...m, nick: to });
      this.dirty.add(key);
    }
    this.nicks.delete(fromKey);
    for (const marks of [this.bots, this.away]) if (marks.delete(fromKey)) marks.add(toKey);
    if (chans.length > 0) this.nicks.set(toKey, new Set([...(this.nicks.get(toKey) ?? []), ...chans]));
    return chans;
  }

  /** A channel was renamed (RENAME #old #new). Moves its user list and nick index. */
  renameChannel(from: string, to: string): void {
    const fromKey = this.server.fold(from);
    const toKey = this.server.fold(to);
    if (fromKey === toKey) return;
    const list = this.channels.get(fromKey);
    if (list) {
      this.dropMembers(toKey);
      this.channels.delete(fromKey);
      this.channels.set(toKey, list);
      for (const nickKey of list.keys()) {
        this.unindex(nickKey, fromKey);
        this.index(nickKey, toKey);
      }
    }
    moveKey(this.names, fromKey, toKey);
    moveKey(this.kept, fromKey, toKey);
    this.sorted.delete(toKey);
    moveKey(this.sorted, fromKey, toKey);
    if (this.dirty.delete(fromKey)) this.dirty.add(toKey);
  }

  /** A channel MODE: "+o-v alice bob" gives alice "@" and takes "+" from bob. */
  mode(channel: string, args: readonly string[]): void {
    const key = this.server.fold(channel);
    this.kept.get(key)?.push({ kind: "mode", args });
    const list = this.channels.get(key);
    if (list && this.applyModes(list, args)) this.dirty.add(key);
  }

  /**
   * Every list is gone: the connection closed. Each channel honk had a list for comes
   * out of takeChanged once more, with an empty list, so the screen drops its users.
   */
  clear(): void {
    const had = [...this.channels.keys()];
    this.channels.clear();
    this.nicks.clear();
    this.names.clear();
    this.kept.clear();
    this.sorted.clear();
    this.dirty.clear();
    for (const marks of [this.bots, this.away]) marks.clear();
    for (const key of had) this.dirty.add(key);
  }

  /**
   * The channels whose list changed since the last call, each with its new sorted list
   * (a new array). For the screen, once per render.
   */
  takeChanged(): Map<string, NickEntry[]> {
    const out = new Map<string, NickEntry[]>();
    for (const key of this.dirty) {
      const list = this.channels.get(key);
      // No list: clear() emptied it.
      const entries = list ? this.sort(list) : [];
      if (list) this.sorted.set(key, entries);
      out.set(key, entries);
    }
    this.dirty.clear();
    return out;
  }

  /** The sorted list of `channel` (empty if honk has none). */
  list(channel: string): NickEntry[] {
    const key = this.server.fold(channel);
    if (this.dirty.has(key) || !this.sorted.has(key)) {
      const list = this.channels.get(key);
      if (!list) return [];
      this.sorted.set(key, this.sort(list));
      this.dirty.delete(key);
    }
    return this.sorted.get(key)!;
  }

  /** Applies a kept change to `list`, the NAMES reply that is now the channel's list. */
  private replay(key: string, list: Map<string, Member>, change: Change): void {
    if (change.kind === "mode") {
      this.applyModes(list, change.args);
      return;
    }
    if (change.kind === "rename") {
      // The reply may have the new nick already, or neither: then there is nothing to do.
      // An old nick in a reply that has the new one is someone who took it since.
      const fromKey = this.server.fold(change.from);
      const toKey = this.server.fold(change.to);
      const m = list.get(fromKey);
      if (!m || (toKey !== fromKey && list.has(toKey))) return;
      list.delete(fromKey);
      this.unindex(fromKey, key);
      list.set(toKey, { ...m, nick: change.to });
      this.index(toKey, key);
      return;
    }
    const nickKey = this.server.fold(change.nick);
    if (change.kind === "leave") {
      if (list.delete(nickKey)) this.unindex(nickKey, key);
      return;
    }
    // The reply may show the JOIN already, with a prefix or a host: keep those.
    if (list.has(nickKey)) return;
    list.set(nickKey, { nick: change.nick, prefixes: "" });
    this.index(nickKey, key);
  }

  /** Gives and takes the prefixes of a MODE's args in `list`. True if one changed. */
  private applyModes(list: Map<string, Member>, args: readonly string[]): boolean {
    let changed = false;
    const { modes, symbols } = parsePrefix(this.server.prefix());
    for (const c of parseModes(args, this.server.chanmodes(), modes)) {
      const at = modes.indexOf(c.mode);
      if (at === -1 || c.arg === undefined) continue;
      const m = list.get(this.server.fold(c.arg));
      const symbol = symbols[at];
      if (!m || symbol === undefined) continue;
      const without = m.prefixes.replace(symbol, "");
      m.prefixes = c.add ? without + symbol : without;
      changed = true;
    }
    return changed;
  }

  private sort(list: Map<string, Member>): NickEntry[] {
    const { symbols } = parsePrefix(this.server.prefix());
    const rank = (prefixes: string): number => {
      let best = symbols.length;
      for (const p of prefixes) {
        const r = symbols.indexOf(p);
        if (r !== -1 && r < best) best = r;
      }
      return best;
    };
    const rows = [...list].map(([key, m]) => ({
      key,
      bot: this.bots.has(key),
      rank: rank(m.prefixes),
      nick: m.nick,
      prefixes: m.prefixes,
    }));
    rows.sort(
      (a, b) =>
        Number(a.bot) - Number(b.bot) ||
        a.rank - b.rank ||
        (a.key < b.key ? -1 : a.key > b.key ? 1 : a.nick < b.nick ? -1 : 1),
    );
    return rows.map((r): NickEntry => {
      const prefix = symbols[r.rank] ?? "";
      const entry: NickEntry = { prefix, nick: r.nick };
      if (r.prefixes.length > 1) entry.ranks = r.prefixes;
      if (r.bot) entry.bot = true;
      if (this.away.has(r.key)) entry.away = true;
      return entry;
    });
  }

  private putHost(nickKey: string, host: string): void {
    if (!host) return;
    for (const key of this.nicks.get(nickKey) ?? []) {
      const m = this.channels.get(key)?.get(nickKey);
      if (m) m.host = host;
    }
  }

  private index(nickKey: string, channelKey: string): void {
    let set = this.nicks.get(nickKey);
    if (!set) this.nicks.set(nickKey, (set = new Set()));
    set.add(channelKey);
  }

  /**
   * Drops the bot mark and away state of a nick that is in none of your channels now:
   * honk would not hear it quit, and someone else could take the nick.
   */
  private dropMarksIfGone(nickKey: string): void {
    if (this.nicks.has(nickKey)) return;
    this.bots.delete(nickKey);
    this.away.delete(nickKey);
  }

  private unindex(nickKey: string, channelKey: string): void {
    const set = this.nicks.get(nickKey);
    if (!set) return;
    set.delete(channelKey);
    if (set.size === 0) this.nicks.delete(nickKey);
  }

  private dropMembers(channelKey: string): void {
    for (const nickKey of this.channels.get(channelKey)?.keys() ?? []) this.unindex(nickKey, channelKey);
  }
}

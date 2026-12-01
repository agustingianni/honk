/**
 * Who is in which channel, and what the screen and the Log say about it: JOIN, PART,
 * QUIT, KICK, NICK, MODE, the topic, and NAMES. The user lists themselves are in
 * userList.ts; this file turns each change into the Lines people see.
 *
 * Membership changes the state in place, like the rest of the manager, through the
 * functions in MembershipHost. A changed Buffer is replaced with putBuffer, never
 * changed in place, so React sees the change. Example: a QUIT of alice, who was in #rust and #bun,
 * shows "alice has quit" in both Buffers and writes a quit event to the Log for each.
 */

import { bufferKey, hasBuffer, makeMessage, putBuffer } from "./buffers.ts";
import { joinText, kickText, modeText, nickText, partText, quitText, renameText, selfKickText, topicText, userModeText } from "./eventText.ts";
import type { LineTags } from "./ircLine.ts";
import type { EventView } from "./logRecorder.ts";
import { batchOf, type Line, type ViewOf } from "./protocol/index.ts";
import { casemappingOf, isChannelName, sameNick, STATUS_BUFFER } from "./names.ts";
import type { UserLists } from "./userList.ts";
import { applyUserModes } from "./userModes.ts";
import type { BufferKind, BufferState, ChatMessage, ServerState } from "../types.ts";

/** What Membership needs from the manager. */
export interface MembershipHost {
  server(serverId: string): ServerState | undefined;
  /** Shows a Line in a Buffer, and opens the Buffer if it has to. */
  show(serverId: string, buffer: string, message: ChatMessage): void;
  /** Writes the Event `v` stands for to the Log, when honk keeps one. */
  log(serverId: string, buffer: string, tags: LineTags, v: EventView): void;
  /** The Buffer called `name`, opened if there is none yet. */
  openBuffer(serverId: string, name: string, kind: BufferKind): BufferState | null;
  closeBuffer(serverId: string, name: string): void;
  /** True while you /cycle `channel`, until its JOIN is answered: your PART keeps its buffer open. */
  cycling(serverId: string, channel: string): boolean;
  /** You were kicked from `channel` (whose key was `key`): its buffer stays open, marked kicked. */
  kicked(serverId: string, channel: string, key: string | undefined): void;
  renameBuffer(serverId: string, from: string, to: string): void;
  mergeBuffer(serverId: string, from: string, into: string): void;
  /** A channel was renamed: updates the Log and reconnect state. */
  renameChannel(serverId: string, from: string, to: string): void;
  /**
   * Your own JOIN of `channel`, after the user list and the Log have it: focus, the
   * "You joined" Line and History are the manager's job. The Line is shown there, not
   * here, because the focus must move first: a Line in the Buffer on screen is read.
   */
  ownJoin(serverId: string, channel: string, buf: BufferState | null, tags: LineTags, replayed: boolean): void;
  /** Tells React the state changed. */
  emit(): void;
}

export class Membership {
  constructor(private readonly host: MembershipHost) {}

  /**
   * A JOIN. `replayed`: a Bouncer replays our JOINs on connect, and nobody saw them (#51).
   * `split`: the netjoin it came in (see splitOf).
   */
  join(serverId: string, users: UserLists, v: ViewOf<"join">, tags: LineTags, replayed: boolean, split?: string): void {
    const server = this.host.server(serverId);
    if (!server) return;
    users.join(v.channel, v.nick);
    const buf = this.host.openBuffer(serverId, v.channel, "channel");
    if (!replayed) this.host.log(serverId, v.channel, tags, v);
    if (same(server, v.nick, server.nick)) {
      this.host.ownJoin(serverId, v.channel, buf, tags, replayed);
      return;
    }
    this.host.show(serverId, v.channel, makeMessage("join", joinText(v.nick, v.channel), { tags, event: { nick: v.nick, move: "join", ...(split && { split }) } }));
  }

  part(serverId: string, users: UserLists, v: ViewOf<"part">, tags: LineTags): void {
    const server = this.host.server(serverId);
    if (!server) return;
    const { nick, channel, reason } = v;
    this.host.log(serverId, channel, tags, v);
    const self = same(server, nick, server.nick);
    // Your PART closes the buffer, but not the PART of a /cycle, whose JOIN comes next.
    // Its user list, with the hosts /ban uses, stays until the NAMES of that JOIN.
    if (!self) users.leave(channel, nick);
    else if (!this.host.cycling(serverId, channel)) {
      users.forget(channel);
      return this.host.closeBuffer(serverId, channel);
    }
    this.host.show(serverId, channel, makeMessage("part", partText(nick, channel, reason), { tags, event: { nick, move: "part" } }));
  }

  /** A QUIT shows in each channel that person was in. `split`: the netsplit it came in (see splitOf). */
  quit(serverId: string, users: UserLists, v: ViewOf<"quit">, tags: LineTags, split?: string): void {
    const server = this.host.server(serverId);
    if (!server) return;
    for (const name of channelBuffers(server, users.quit(v.nick))) {
      this.host.show(serverId, name, makeMessage("part", quitText(v.nick, v.reason), { event: { nick: v.nick, move: "quit", ...(split && { split }) } }));
      this.host.log(serverId, name, tags, v);
    }
  }

  /** `key`: for a kick of you, the channel's key, for a /join back. */
  kick(serverId: string, users: UserLists, v: ViewOf<"kick">, tags: LineTags, key?: string): void {
    const server = this.host.server(serverId);
    if (!server) return;
    const { channel, nick, reason } = v;
    const by = v.by || "someone";
    this.host.log(serverId, channel, tags, v);
    if (same(server, nick, server.nick)) {
      users.forget(channel);
      // The buffer stays, with the kick as a Mention, so you notice it from anywhere.
      this.host.kicked(serverId, channel, key);
      const text = selfKickText(by, channel, reason);
      // A channel you closed has no buffer: say it in *status.
      if (hasBuffer(server, channel)) {
        this.host.show(serverId, channel, makeMessage("error", text, { tags, from: by, isMention: true }));
      } else {
        this.host.show(serverId, STATUS_BUFFER, makeMessage("error", text, { tags }));
      }
      return;
    }
    users.leave(channel, nick);
    this.host.show(serverId, channel, makeMessage("error", kickText(nick, by, reason)));
  }

  /**
   * A NICK. `nickBefore` is the Session's nick before this line: its nick after it is
   * already the new one, so this is how a NICK of ours is told apart.
   */
  nick(serverId: string, users: UserLists, v: ViewOf<"nick">, nickBefore: string, tags: LineTags): void {
    const server = this.host.server(serverId);
    if (!server) return;
    const { from: oldNick, to: newNick } = v;
    const chans = users.rename(oldNick, newNick);
    if (same(server, oldNick, nickBefore)) {
      server.nick = newNick;
      this.host.show(serverId, STATUS_BUFFER, makeMessage("system", `You are now known as ${newNick}`));
      return;
    }
    const line = nickText(oldNick, newNick);
    for (const name of channelBuffers(server, chans)) {
      this.host.show(serverId, name, makeMessage("system", line));
      this.host.log(serverId, name, tags, v);
    }
    // An open DM follows the person to the new nick. If a DM with the new nick is
    // already open, the old one is merged into it, so one person has one DM.
    if (hasBuffer(server, oldNick)) {
      this.moveBuffer(serverId, server, oldNick, newNick);
      this.host.show(serverId, newNick, makeMessage("system", line));
      this.host.log(serverId, newNick, tags, v);
    }
  }

  /**
   * Buffer `from` takes the name `to`: a DM after a nick change, a channel after a
   * rename. If another Buffer already has that name, `from` is merged into it.
   */
  private moveBuffer(serverId: string, server: ServerState, from: string, to: string): void {
    if (hasBuffer(server, to) && !same(server, from, to)) this.host.mergeBuffer(serverId, from, to);
    else this.host.renameBuffer(serverId, from, to);
  }

  /** A channel was renamed (IRCv3 draft/channel-rename): "RENAME #old #new :reason". */
  rename(serverId: string, users: UserLists, v: ViewOf<"rename">, tags: LineTags): void {
    const server = this.host.server(serverId);
    if (!server || !v.from || !v.to) return;
    users.renameChannel(v.from, v.to);
    if (!hasBuffer(server, v.from)) return;
    this.moveBuffer(serverId, server, v.from, v.to);
    this.host.renameChannel(serverId, v.from, v.to);
    this.host.show(serverId, v.to, makeMessage("system", renameText(v.by, v.from, v.to, v.reason), { tags }));
    this.host.log(serverId, v.to, tags, v);
  }

  /**
   * A MODE line. In a channel you are in, it shows and is logged as an Event: "ChanServ
   * sets +o goose". One on you shows in *status: "Your modes: +i", and the status bar
   * shows your modes (server.userModes). The user list follows the op and voice changes.
   */
  mode(serverId: string, users: UserLists, v: ViewOf<"mode">, tags: LineTags): void {
    users.mode(v.target, v.modes);
    const modes = v.modes.join(" ");
    if (isChannelName(v.target)) {
      // One with no source can't go in the Log, so it does not show either.
      if (!v.nick || !this.host.openBuffer(serverId, v.target, "channel")) return this.host.emit();
      this.host.log(serverId, v.target, tags, v);
      this.host.show(serverId, v.target, makeMessage("system", modeText(v.nick, modes), { tags, modeChange: { by: v.nick, args: v.modes } }));
      return;
    }
    const server = this.host.server(serverId);
    if (!sameNick(v.target, server?.nick, casemappingOf(server))) return this.host.emit();
    if (server) server.userModes = applyUserModes(server.userModes ?? "", v.modes[0] ?? "");
    const self = !v.nick || sameNick(v.nick, server?.nick, casemappingOf(server));
    this.host.show(serverId, STATUS_BUFFER, makeMessage("system", userModeText(modes, self ? undefined : v.nick), { tags }));
  }

  /** Someone set the topic: "alice changed the topic to: ...". */
  topic(serverId: string, v: ViewOf<"topic">, tags: LineTags): void {
    const server = this.host.server(serverId);
    const buf = this.host.openBuffer(serverId, v.channel, "channel");
    if (!server || !buf) return;
    setTopic(server, v.channel, buf, v.text);
    this.host.log(serverId, v.channel, tags, v);
    this.host.show(serverId, v.channel, makeMessage("system", topicText(v.nick || "someone", v.text)));
  }

  /**
   * The topic the server says a channel has (332), or that it has none (331). It always
   * goes in the header. In the chat it shows when `asked` (you typed /topic, which also
   * says "No topic is set."), when `joined` (you typed /join), or when it replaces another
   * topic, even no topic. So opening honk on a Bouncer, which joins every channel again, prints none.
   * False when the channel has no buffer (you are not in it).
   */
  topicReply(serverId: string, channel: string, topic: string, why: { asked?: boolean; joined?: boolean } = {}): boolean {
    const server = this.host.server(serverId);
    const buf = this.host.openBuffer(serverId, channel, "channel");
    if (!server || !buf) return false;
    const replaced = buf.topic !== undefined && buf.topic !== topic;
    setTopic(server, channel, buf, topic);
    if (why.asked || (topic && (why.joined || replaced))) {
      this.host.show(serverId, channel, makeMessage("system", topic ? `Topic: ${topic}` : "No topic is set."));
    } else {
      this.host.emit();
    }
    return true;
  }

  /**
   * 333, after the topic you asked for: "Set by alice on 2026-11-28 14:03". `who` may be
   * a full mask (alice!a@host), and `setAt` is in Unix seconds.
   */
  topicSetBy(serverId: string, channel: string, who: string, setAt: string): void {
    const nick = who.split("!")[0] || "someone";
    // No time, 0, or one out of range: say only who.
    const date = unixDate(setAt);
    const when = date ? ` on ${date}` : "";
    this.host.show(serverId, channel, makeMessage("system", `Set by ${nick}${when}`));
  }

  /**
   * 324, the modes of `channel` you asked for: "Modes of #honk: +nt". In the channel, or
   * in `elsewhere` (where you are) when honk has no buffer for it.
   */
  modesReply(serverId: string, channel: string, modes: readonly string[], elsewhere: string): void {
    const text = modes.length ? `Modes of ${channel}: ${modes.join(" ")}` : `${channel} has no modes set.`;
    this.host.show(serverId, this.channelOr(serverId, channel, elsewhere), makeMessage("system", text));
  }

  /** 329, after a 324 you asked for: "#honk was created on 2026-11-28 14:03". `createdAt` is in Unix seconds. */
  createdReply(serverId: string, channel: string, createdAt: string, elsewhere: string): void {
    const date = unixDate(createdAt);
    if (!date) return;
    this.host.show(serverId, this.channelOr(serverId, channel, elsewhere), makeMessage("system", `${channel} was created on ${date}`));
  }

  /** `channel` if it has a buffer, else `elsewhere`. */
  private channelOr(serverId: string, channel: string, elsewhere: string): string {
    const server = this.host.server(serverId);
    return server && hasBuffer(server, channel) ? channel : elsewhere;
  }

  /** 366: the NAMES list of `channel` is complete. */
  endOfNames(users: UserLists, channel: string): void {
    users.endOfNames(channel);
    this.host.emit();
  }

  /**
   * Puts the user lists that changed into their channel buffers, sorted, once per
   * render: a netsplit of 2000 QUITs sorts each channel once, not 2000 times (#204).
   */
  syncUsers(serverId: string, users: UserLists): void {
    const changed = users.takeChanged();
    const server = this.host.server(serverId);
    if (!server || changed.size === 0) return;
    for (const [key, list] of changed) {
      const name = bufferKey(server, key);
      const buf = server.buffers[name];
      if (buf?.kind !== "channel") continue;
      putBuffer(server, name, { ...buf, users: list });
    }
  }
}

/**
 * The netsplit or netjoin batch a QUIT or JOIN came in, as the folded line names it
 * (#177). The batch parameters are the two servers that split or joined again:
 *
 *   BATCH +ns netsplit irc.a irc.b  ->  "netsplit irc.a <-> irc.b"
 */
export function splitOf(line: Line): string | undefined {
  const batch = batchOf(line, "netsplit") ?? batchOf(line, "netjoin");
  return batch && `${batch.type} ${batch.params.join(" <-> ")}`.trim();
}

/** True when this server sees two names as one: "#Rust" and "#rust". */
function same(server: ServerState, a: string, b: string): boolean {
  return sameNick(a, b, casemappingOf(server));
}

/** The buffer names of channel keys from the user lists, for the channels honk shows. */
function channelBuffers(server: ServerState, keys: readonly string[]): string[] {
  return keys.flatMap((key) => {
    const name = bufferKey(server, key);
    return server.buffers[name]?.kind === "channel" ? [name] : [];
  });
}

/** A new Buffer object with the topic, so React sees the change. */
function setTopic(server: ServerState, channel: string, buf: BufferState, topic: string): void {
  putBuffer(server, bufferKey(server, channel), { ...buf, topic });
}

/** A local date and time, such as "2026-11-28 14:03". */
/** A time in Unix seconds from a reply, as "2026-11-28 14:03". Undefined for none, 0, or one out of range. */
function unixDate(seconds: string): string | undefined {
  const date = new Date(Number(seconds) * 1000);
  return date.getTime() > 0 ? dateTime(date) : undefined;
}

function dateTime(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

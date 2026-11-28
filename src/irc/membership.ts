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
import { joinText, kickText, nickText, partText, quitText, topicText } from "./eventText.ts";
import { lineTime, type TimeTags } from "./ircLine.ts";
import type { EventInput } from "./logRecorder.ts";
import { casemappingOf, sameNick, STATUS_BUFFER } from "./names.ts";
import type { UserLists } from "./userList.ts";
import type { BufferKind, BufferState, ChatMessage, ServerState } from "../types.ts";

/** What Membership needs from the manager. */
export interface MembershipHost {
  server(serverId: string): ServerState | undefined;
  /** Shows a Line in a Buffer, and opens the Buffer if it has to. */
  show(serverId: string, buffer: string, message: ChatMessage): void;
  /** Writes an event Line to the Log, when honk keeps one. */
  log(serverId: string, buffer: string, tags: TimeTags, event: EventInput): void;
  /** The Buffer called `name`, opened if there is none yet. */
  openBuffer(serverId: string, name: string, kind: BufferKind): BufferState | null;
  closeBuffer(serverId: string, name: string): void;
  renameBuffer(serverId: string, from: string, to: string): void;
  mergeBuffer(serverId: string, from: string, into: string): void;
  /**
   * Your own JOIN of `channel`, after the user list and the Log have it: focus, the
   * "You joined" Line and History are the manager's job. The Line is shown there, not
   * here, because the focus must move first: a Line in the Buffer on screen is read.
   */
  ownJoin(serverId: string, channel: string, buf: BufferState | null, tags: JoinTags, replayed: boolean): void;
  /** Tells React the state changed. */
  emit(): void;
}

/** The time and msgid of a JOIN, for its Line. */
export type JoinTags = Pick<ChatMessage, "timestamp" | "timeFromServer" | "msgid">;

export class Membership {
  constructor(private readonly host: MembershipHost) {}

  /** A JOIN. `replayed`: a Bouncer replays our JOINs on connect, and nobody saw them (#51). */
  join(serverId: string, users: UserLists, who: string, channel: string, tags: TimeTags, replayed: boolean): void {
    const server = this.host.server(serverId);
    if (!server) return;
    users.join(channel, who);
    const buf = this.host.openBuffer(serverId, channel, "channel");
    if (!replayed) this.host.log(serverId, channel, tags, { kind: "join", nick: who, text: "" });
    const joinTags = { ...lineTime(tags), ...(tags.msgid ? { msgid: tags.msgid } : {}) };
    if (same(server, who, server.nick)) {
      this.host.ownJoin(serverId, channel, buf, joinTags, replayed);
      return;
    }
    this.host.show(serverId, channel, makeMessage("join", joinText(who, channel), joinTags));
  }

  part(serverId: string, users: UserLists, nick: string, channel: string, reason: string, tags: TimeTags): void {
    const server = this.host.server(serverId);
    if (!server) return;
    this.host.log(serverId, channel, tags, { kind: "part", nick, text: reason });
    if (same(server, nick, server.nick)) {
      users.forget(channel);
      this.host.closeBuffer(serverId, channel);
      return;
    }
    users.leave(channel, nick);
    this.host.show(serverId, channel, makeMessage("part", partText(nick, channel, reason)));
  }

  /** A QUIT shows in each channel that person was in. */
  quit(serverId: string, users: UserLists, nick: string, reason: string, tags: TimeTags): void {
    const server = this.host.server(serverId);
    if (!server) return;
    for (const name of channelBuffers(server, users.quit(nick))) {
      this.host.show(serverId, name, makeMessage("part", quitText(nick, reason)));
      this.host.log(serverId, name, tags, { kind: "quit", nick, text: reason });
    }
  }

  kick(
    serverId: string,
    users: UserLists,
    kick: { channel: string; nick: string; by: string; reason: string },
    tags: TimeTags,
  ): void {
    const server = this.host.server(serverId);
    if (!server) return;
    const { channel, nick, reason } = kick;
    const by = kick.by || "someone";
    this.host.log(serverId, channel, tags, { kind: "kick", nick: by, subject: nick, text: reason });
    if (same(server, nick, server.nick)) {
      users.forget(channel);
      // The channel's buffer goes away, so say why in *status, where the view lands.
      this.host.closeBuffer(serverId, channel);
      this.host.show(
        serverId,
        STATUS_BUFFER,
        makeMessage("error", `You were kicked from ${channel} by ${by}${reason ? ` (${reason})` : ""}`),
      );
      return;
    }
    users.leave(channel, nick);
    this.host.show(serverId, channel, makeMessage("error", kickText(nick, by, reason)));
  }

  /**
   * A NICK. `nickBefore` is the Session's nick before this line: its nick after it is
   * already the new one, so this is how a NICK of ours is told apart.
   */
  nick(serverId: string, users: UserLists, oldNick: string, newNick: string, nickBefore: string, tags: TimeTags): void {
    const server = this.host.server(serverId);
    if (!server) return;
    const chans = users.rename(oldNick, newNick);
    if (same(server, oldNick, nickBefore)) {
      server.nick = newNick;
      this.host.show(serverId, STATUS_BUFFER, makeMessage("system", `You are now known as ${newNick}`));
      return;
    }
    const line = nickText(oldNick, newNick);
    const event = { kind: "nick", nick: oldNick, subject: newNick, text: "" } as const;
    for (const name of channelBuffers(server, chans)) {
      this.host.show(serverId, name, makeMessage("system", line));
      this.host.log(serverId, name, tags, event);
    }
    // An open DM follows the person to the new nick. If a DM with the new nick is
    // already open, the old one is merged into it, so one person has one DM.
    if (hasBuffer(server, oldNick)) {
      if (hasBuffer(server, newNick) && !same(server, oldNick, newNick)) {
        this.host.mergeBuffer(serverId, oldNick, newNick);
      } else {
        this.host.renameBuffer(serverId, oldNick, newNick);
      }
      this.host.show(serverId, newNick, makeMessage("system", line));
      this.host.log(serverId, newNick, tags, event);
    }
  }

  /** A MODE on a channel: "+o alice" moves alice to the ops. */
  mode(users: UserLists, target: string, modes: readonly string[]): void {
    users.mode(target, modes);
    this.host.emit();
  }

  /** Someone set the topic: "alice changed the topic to: ...". */
  topic(serverId: string, channel: string, who: string, topic: string, tags: TimeTags): void {
    const server = this.host.server(serverId);
    const buf = this.host.openBuffer(serverId, channel, "channel");
    if (!server || !buf) return;
    setTopic(server, channel, buf, topic);
    this.host.log(serverId, channel, tags, { kind: "topic", nick: who, text: topic });
    this.host.show(serverId, channel, makeMessage("system", topicText(who, topic)));
  }

  /**
   * The topic the server says a channel has (332), or that it has none (331). As you
   * join it shows only a changed topic; `asked` (you typed /topic) always shows it,
   * or "No topic is set.".
   */
  topicReply(serverId: string, channel: string, topic: string, asked = false): void {
    const server = this.host.server(serverId);
    const buf = this.host.openBuffer(serverId, channel, "channel");
    if (!server || !buf) return;
    const changed = buf.topic !== topic;
    setTopic(server, channel, buf, topic);
    if (asked || (topic && changed)) {
      this.host.show(serverId, channel, makeMessage("system", topic ? `Topic: ${topic}` : "No topic is set."));
    } else {
      this.host.emit();
    }
  }

  /**
   * 333, after the topic you asked for: "Set by alice on 2026-11-28 14:03". `who` may be
   * a full mask (alice!a@host), and `setAt` is in Unix seconds.
   */
  topicSetBy(serverId: string, channel: string, who: string, setAt: string): void {
    const nick = who.split("!")[0] || "someone";
    const date = new Date(Number(setAt) * 1000);
    // No time, 0, or one out of range: say only who.
    const when = date.getTime() > 0 ? ` on ${dateTime(date)}` : "";
    this.host.show(serverId, channel, makeMessage("system", `Set by ${nick}${when}`));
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
function dateTime(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * The offline demo as it runs: `honk --demo` and /demo. demo.ts holds the data (the
 * networks, the people, the timeline); this turns it into servers and plays it.
 *
 * A demo server has no connection. Demo answers what you type there:
 *
 *   you in #honk: "hi"         -> your Line, and a reply from someone in #honk later
 *   /join #new                 -> opens #new at once, with you in its user list
 *   /connect irc.libera.chat   -> "/connect does not work in the offline demo..."
 */

import { channelOnly, insideOnly, parseTopic, usage } from "./commands.ts";
import { addBuffer, bufferKey, createBuffer, findBuffer, hasBuffer, makeMessage, putBuffer } from "./buffers.ts";
import {
  DEMO_AMBIENT,
  DEMO_HISTORY,
  DEMO_NETWORKS,
  DEMO_NICK,
  DEMO_REPLIES,
  DEMO_START,
  DEMO_TIMELINE,
  demoWhois,
  type DemoEvent,
} from "./demo.ts";
import { selfJoinText, topicText } from "./eventText.ts";
import {
  bufferKindFor,
  casemappingOf,
  ANY_CHANTYPES,
  isChannelName,
  mentionsNick,
  sameNick,
  STATUS_BUFFER,
} from "./names.ts";
import { isLineForYou } from "./chat.ts";
import { DEFAULT_CASEMAPPING } from "./protocol/casemapping.ts";
import { DEFAULT_CHANTYPES } from "./protocol/isupport.ts";
import { describeErrorReply, whoisLines } from "./replies.ts";
import type { BufferKind, BufferState, ChatMessage, MessageKind, NickEntry, ServerState } from "../types.ts";

/** How long someone takes to answer you, and the gap between ambient lines. */
const DEMO_REPLY_DELAY_MS = 1_200;
const DEMO_AMBIENT_EVERY_MS = 7_000;
/** Mode prefixes, highest first, for sorting the demo's user lists. */
const PREFIX_ORDER = "~&@%+";

/** Sorts a user list by mode (ops, then voice, then everyone else), then by nick. */
function sortUsers(users: NickEntry[]): NickEntry[] {
  const rank = (p: string) => (p ? PREFIX_ORDER.indexOf(p[0]!) : PREFIX_ORDER.length);
  return [...users].sort((a, b) => rank(a.prefix) - rank(b.prefix) || a.nick.localeCompare(b.nick));
}

/** A demo channel's users from "@alice"-style entries, with you (`nick`) added. */
function demoUsers(entries: string[], nick: string): NickEntry[] {
  const users = entries.map((entry): NickEntry => {
    const prefix = PREFIX_ORDER.includes(entry[0]!) ? entry[0]! : "";
    return { prefix, nick: entry.slice(prefix.length) };
  });
  // Demo servers never send a CASEMAPPING, so they keep the default.
  if (!users.some((u) => sameNick(u.nick, nick, DEFAULT_CASEMAPPING))) {
    users.push({ prefix: "", nick });
  }
  return sortUsers(users);
}

/**
 * The demo networks as servers, with their Buffers and Lines. A Line `mins` minutes
 * old is that long before `now`. The start Buffer (DEMO_START) has no badge.
 */
export function demoServers(now: number): ServerState[] {
  return DEMO_NETWORKS.map((net) => {
    const server: ServerState = {
      id: net.id,
      name: net.name,
      // No host: nothing can connect it, and the wake check skips it.
      config: { id: net.id, host: "", nick: DEMO_NICK, autoConnect: false, via: net.via },
      status: "connected",
      nick: DEMO_NICK,
      casemapping: DEFAULT_CASEMAPPING,
      bufferCasemapping: DEFAULT_CASEMAPPING,
      chantypes: DEFAULT_CHANTYPES,
      tls: true,
      buffers: {},
      bufferOrder: [],
    };
    for (const def of net.buffers) {
      const kind = bufferKindFor(def.name, server.chantypes);
      const buf = createBuffer(def.name, kind);
      buf.topic = def.topic ?? "";
      if (kind === "channel") buf.users = demoUsers(def.users ?? [], DEMO_NICK);
      for (const line of def.lines) {
        const msg = makeMessage(line.kind, line.text, {
          from: line.from,
          timestamp: now - line.mins * 60_000,
          modeChange: line.modeChange,
          event: line.event,
          isMention: line.from !== undefined && mentionsNick(line.text, DEMO_NICK, DEFAULT_CASEMAPPING),
          toYou: line.from !== undefined && kind === "dm",
        });
        buf.messages.push(msg);
        if (line.unread) {
          buf.unread += 1;
          buf.hasMention ||= isLineForYou(msg);
          buf.firstUnreadId ??= msg.id;
        }
      }
      // The start Buffer is on screen, so it has no badge. Its divider stays until you leave.
      if (net.id === DEMO_START.serverId && def.name === DEMO_START.buffer) {
        buf.unread = 0;
        buf.hasMention = false;
      }
      addBuffer(server, buf);
    }
    return server;
  });
}

/** What Demo needs from the manager. */
export interface DemoHost {
  server(serverId: string): ServerState | undefined;
  /** Shows a Line in a Buffer, and opens the Buffer if it has to. */
  show(serverId: string, buffer: string, message: ChatMessage): void;
  /** Opens a Buffer, or returns the one already open. */
  openBuffer(serverId: string, name: string, kind?: BufferKind): BufferState | null;
  closeBuffer(serverId: string, name: string): void;
  /** Puts a Buffer on screen. */
  focus(serverId: string, name: string): void;
  /** You sent a Line to this Buffer: its divider goes, unless it has a badge. */
  clearReadDivider(serverId: string, name: string): void;
}

export class Demo {
  /** The servers of the demo, once it started. */
  private readonly ids = new Set<string>();
  /** How many replies the demo people gave, to pick the next person and text. */
  private replyCount = 0;

  constructor(private readonly host: DemoHost) {}

  get started(): boolean {
    return this.ids.size > 0;
  }

  /** True if `serverId` is a demo server. */
  has(serverId: string): boolean {
    return this.ids.has(serverId);
  }

  /** The demo servers are in place: remember them, and start the timeline of incoming Lines. */
  start(serverIds: string[]): void {
    for (const id of serverIds) this.ids.add(id);
    for (const event of DEMO_TIMELINE) {
      setTimeout(() => this.incoming(event), event.afterMs);
    }
    const lastMs = Math.max(...DEMO_TIMELINE.map((e) => e.afterMs));
    let next = 0;
    setTimeout(() => {
      setInterval(() => {
        this.incoming(DEMO_AMBIENT[next % DEMO_AMBIENT.length]!);
        next += 1;
      }, DEMO_AMBIENT_EVERY_MS);
    }, lastMs);
  }

  /** You typed `text` in a Buffer of a demo server. Someone answers it later. */
  say(serverId: string, buffer: string, text: string): void {
    const server = this.host.server(serverId);
    if (!server) return;
    this.host.clearReadDivider(serverId, buffer);
    this.send(serverId, buffer, makeMessage("message", text, { from: server.nick, isSelf: true }));
  }

  /**
   * Runs a command on a demo server. True if it handled the command; false lets the
   * normal handler run it (/help, /clear, /quit...).
   */
  command(
    cmd: string,
    args: string[],
    rest: string,
    server: ServerState,
    activeBuffer: string,
    reply: (text: string, kind?: MessageKind) => void,
  ): boolean {
    const id = server.id;
    switch (cmd) {
      case "j":
      case "join": {
        if (!args[0]) {
          reply(usage("join"), "error");
          return true;
        }
        const targets = args[0]
          .split(",")
          .filter(Boolean)
          .map((c) => (isChannelName(c, ANY_CHANTYPES) ? c : `#${c}`));
        for (const target of targets) {
          if (!hasBuffer(server, target)) {
            const buf = this.host.openBuffer(id, target, "channel");
            if (buf) putBuffer(server, target, { ...buf, users: demoUsers([], server.nick) });
            this.host.show(id, target, makeMessage("join", selfJoinText(target), { isSelf: true }));
          }
          this.host.focus(id, target);
        }
        return true;
      }

      case "p":
      case "part":
      case "leave": {
        const target = args[0] && isChannelName(args[0], server.chantypes) ? args[0] : activeBuffer;
        if (target === STATUS_BUFFER) {
          reply(insideOnly("part"), "error");
        } else if (!hasBuffer(server, target)) {
          // What a real server answers: 442 ERR_NOTONCHANNEL.
          reply(describeErrorReply("err_notonchannel", [target], "")!, "error");
        } else {
          this.host.closeBuffer(id, target);
        }
        return true;
      }

      case "msg":
      case "query": {
        const target = args[0];
        const text = args.slice(1).join(" ");
        if (!target) {
          reply(usage("msg"), "error");
          return true;
        }
        this.host.openBuffer(id, target);
        this.host.focus(id, target);
        if (text) this.send(id, target, makeMessage("message", text, { from: server.nick, isSelf: true }));
        return true;
      }

      case "me": {
        if (activeBuffer === STATUS_BUFFER) {
          reply(insideOnly("me"), "error");
          return true;
        }
        if (!rest) {
          reply(usage("me"), "error");
          return true;
        }
        this.send(id, activeBuffer, makeMessage("action", rest, { from: server.nick, isSelf: true }));
        return true;
      }

      case "nick": {
        const next = args[0];
        if (!next) {
          reply(usage("nick"), "error");
          return true;
        }
        const old = server.nick;
        const casemapping = casemappingOf(server);
        // Someone in your channels or DMs has it: refuse, as a server does with 433.
        // Changing only the case of your own nick is fine.
        const taken =
          !sameNick(next, old, casemapping) &&
          server.bufferOrder.some((name) => {
            const buf = server.buffers[name];
            if (buf?.kind === "dm") return sameNick(buf.name, next, casemapping);
            return buf?.users.some((u) => sameNick(u.nick, next, casemapping)) ?? false;
          });
        if (taken) {
          reply(describeErrorReply("err_nicknameinuse", [next], "Nickname is already in use")!, "error");
          return true;
        }
        for (const name of server.bufferOrder) {
          const buf = server.buffers[name];
          if (buf?.kind !== "channel") continue;
          const users = buf.users.map((u) => (sameNick(u.nick, old, casemapping) ? { ...u, nick: next } : u));
          putBuffer(server, name, { ...buf, users: sortUsers(users) });
        }
        server.nick = next;
        server.config = { ...server.config, nick: next };
        reply(`You are now known as ${next}`);
        return true;
      }

      case "topic": {
        const parsed = parseTopic(args, rest, server.chantypes);
        const channel = parsed.channel || activeBuffer;
        const buf = server.buffers[bufferKey(server, channel)];
        if (parsed.channel && buf?.kind !== "channel") {
          // What a real server answers: 442 ERR_NOTONCHANNEL.
          reply(describeErrorReply("err_notonchannel", [channel], "")!, "error");
          return true;
        }
        if (buf?.kind !== "channel") {
          reply(channelOnly("topic"), "error");
          return true;
        }
        if (parsed.kind === "show") {
          reply(buf.topic ? `Topic: ${buf.topic}` : "No topic is set.");
          return true;
        }
        const topic = parsed.kind === "set" ? parsed.text : "";
        putBuffer(server, channel, { ...buf, topic });
        reply(topicText(server.nick, topic));
        return true;
      }

      case "whois": {
        if (!args[0]) {
          reply(usage("whois"), "error");
          return true;
        }
        // The channels the nick is in, as a real WHOIS lists them: "@#honk #bun".
        const casemapping = casemappingOf(server);
        const channels = server.bufferOrder.flatMap((key) => {
          const buf = server.buffers[key];
          const user = buf?.users.find((u) => sameNick(u.nick, args[0], casemapping));
          return buf && user ? [`${user.prefix}${buf.name}`] : [];
        });
        for (const line of whoisLines(demoWhois(args[0], server.name, channels))) reply(line);
        return true;
      }

      case "history": {
        const buf = findBuffer(server, activeBuffer);
        if (!buf || buf.kind === "status") {
          reply(insideOnly("history"), "error");
          return true;
        }
        const oldest = buf.messages[0]?.timestamp ?? Date.now();
        DEMO_HISTORY.forEach((line, i) => {
          const minsBefore = DEMO_HISTORY.length - i;
          this.host.show(
            id,
            activeBuffer,
            makeMessage("message", line.text, {
              from: line.from,
              timestamp: oldest - minsBefore * 60_000,
              isHistory: true,
            }),
          );
        });
        return true;
      }

      case "connect":
      case "server":
      case "disconnect":
      case "raw": {
        reply(`/${cmd} does not work in the offline demo. Quit and start honk without --demo.`, "error");
        return true;
      }

      default:
        return false;
    }
  }

  /**
   * Shows a line of yours, and someone answers it later. In a channel you are not in,
   * a real server refuses it with 404: the line is "not sent", and nobody answers.
   */
  private send(serverId: string, bufferName: string, line: ChatMessage): void {
    const server = this.host.server(serverId);
    if (!server) return;
    const buf = server.buffers[bufferKey(server, bufferName)];
    const notIn =
      buf?.kind === "channel" && !buf.users.some((u) => sameNick(u.nick, server.nick, casemappingOf(server)));
    if (notIn) {
      this.host.show(serverId, bufferName, { ...line, delivery: "failed" });
      const refusal = describeErrorReply("err_cannotsendtochan", [bufferName], "Cannot send to channel")!;
      this.host.show(serverId, bufferName, makeMessage("error", refusal));
      return;
    }
    this.host.show(serverId, bufferName, line);
    this.respond(serverId, bufferName);
  }

  /** A Line from a demo person. Skipped if it is for a channel you have left. */
  private incoming(event: DemoEvent): void {
    const server = this.host.server(event.serverId);
    if (!server) return;
    const isDm = bufferKindFor(event.buffer, server.chantypes) === "dm";
    if (!isDm && !hasBuffer(server, event.buffer)) return;
    this.host.show(
      event.serverId,
      event.buffer,
      makeMessage(event.kind ?? "message", event.text, {
        from: event.from,
        isMention: mentionsNick(event.text, server.nick, casemappingOf(server)),
        toYou: isDm,
      }),
    );
  }

  /** Someone answers what you said: the other person in a DM, someone in the channel otherwise. */
  private respond(serverId: string, bufferName: string): void {
    const server = this.host.server(serverId);
    const buf = server && server.buffers[bufferKey(server, bufferName)];
    if (!server || !buf) return;
    let from = bufferName;
    if (buf.kind === "channel") {
      const casemapping = casemappingOf(server);
      const others = buf.users.filter((u) => !sameNick(u.nick, server.nick, casemapping));
      if (others.length === 0) return;
      from = others[this.replyCount % others.length]!.nick;
    }
    const text = DEMO_REPLIES[this.replyCount % DEMO_REPLIES.length]!;
    this.replyCount += 1;
    setTimeout(() => this.incoming({ serverId, buffer: bufferName, from, text }), DEMO_REPLY_DELAY_MS);
  }
}

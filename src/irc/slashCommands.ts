/**
 * The slash commands as they run: "/join #rust", "/msg alice hi", "/history 100".
 * commands.ts is the table of commands (names, syntax, help); this runs them.
 *
 * Commands gets what it needs from the manager through CommandHost. A reply goes to the
 * Buffer you are in:
 *
 *   /join              -> "Usage: /join <#channel>[,<#channel>...] [<key>[,<key>...]]"
 *   /me waves in *status -> "Use /me inside a channel or DM."
 *   /frobnicate        -> "/frobnicate is not a command. Type /help to list the commands."
 */

import { newServerId, serversFor } from "../config.ts";
import { mergeChannels, parseConnectArgs, resolvePort, type ConnectTarget } from "../connectTarget.ts";
import { ACCOUNT_REGISTRATION_CAP, registerParams } from "./accountRegistration.ts";
import { FINGERPRINT_EXAMPLE, parseFingerprint } from "./protocol/certErrors.ts";
import type { Pinning } from "./trust.ts";
import type { ChatKind } from "./echo.ts";
import { bufferKey, canPin, hasBuffer, MAX_MESSAGES_WITH_HISTORY, makeMessage, putBuffer } from "./buffers.ts";
import {
  banMask,
  channelOnly,
  description,
  findSlashCommand,
  insideOnly,
  isMask,
  modeLines,
  SLASH_COMMANDS,
  syntax,
  topicToDelete,
  unbanMasks,
  usage,
} from "./commands.ts";
import type { AskedKind } from "./askedReplies.ts";
import { askOlder, type HistoryEdge, type HistoryRequest } from "./history.ts";
import { parseIgnoreEntry, silenceMask, withEntry, withoutMask } from "./ignore.ts";
import { MODE_LISTS, modeListLetter, modeListsAsked, modeListOfWord } from "./modeLists.ts";
import { bufferKindFor, casemappingOf, isChannelName, nameKey, sameNick, STATUS_BUFFER, statusTarget, viaServer } from "./names.ts";
import { byteLength, InvalidLineError, type Session } from "./protocol/index.ts";
import { parseMessage } from "./protocol/message.ts";
import { keyName, keyOr } from "../keys.ts";
import type { ActiveBuffer, ChatMessage, MessageKind, ServerConfig, ServerState } from "../types.ts";

/** Says that a topic or reason was cut to fit one line (see Session.fit). */
export function cutNote(what: string, sent: string): string {
  return `The ${what} was too long for one line, so honk cut it to ${byteLength(sent)} bytes.`;
}

/**
 * Why `text` can't go out: it is longer, in UTF-8 bytes, than the server's ISUPPORT
 * `token` allows, and the server would cut it. Undefined when it fits, or without the token:
 *
 *   TOPICLEN=390, a 500-byte topic -> "The topic can be at most 390 bytes here; this one is 500."
 */
function tooLong(session: Session, token: string, what: string, text: string): string | undefined {
  const limit = session.isupport.length(token);
  const bytes = byteLength(text);
  if (limit === undefined || bytes <= limit) return undefined;
  return `The ${what} can be at most ${limit} bytes here; this one is ${bytes}.`;
}

/** Why a command or a message can't go out now, and what to do about it. */
export function notConnectedText(server: ServerState | undefined): string {
  if (!server?.config.host) {
    return "Not connected. Connect with /connect <host> [#channel].";
  }
  switch (server.status) {
    case "connecting":
      return `Still connecting to ${server.name}. Wait a moment and try again.`;
    case "reconnecting":
      return `Reconnecting to ${server.name}. Wait a moment, or type /connect to retry now.`;
    default:
      return `Not connected to ${server.name}. Type /connect to reconnect.`;
  }
}

/**
 * Why a /msg or /notice to a name such as ":alice" is refused: a middle param can't start with ":",
 * or the server would read the rest as the text.
 */
function colonTargetText(target: string): string {
  return `Can't send to "${target}": a nick or channel name can't start with ":".`;
}

/**
 * Why /msg or /notice to "=bob" is refused: a name with "=" is a DCC chat, which no
 * server can deliver to, and a nick can't start with "=".
 */
function dccTargetText(target: string): string {
  return `${target} is a DCC chat: type in its buffer to talk there.`;
}

/** The mode each of /op, /deop, /voice, /devoice and /ban, /unban gives or takes. */
const MODE_COMMANDS: Readonly<Record<string, string>> = {
  op: "+o",
  deop: "-o",
  voice: "+v",
  devoice: "-v",
  ban: "+b",
  unban: "-b",
};

/** What Commands needs from the manager. */
export interface CommandHost {
  /** The Buffer on screen. */
  active(): ActiveBuffer | undefined;
  server(serverId: string): ServerState | undefined;
  /** All servers, in sidebar order. */
  servers(): ServerState[];
  /** The Session of a registered connection: a command can go out on it. */
  session(serverId: string): Session | undefined;
  /** True while honk is connected to this server, or trying to connect. */
  isTrying(serverId: string): boolean;
  /** Shows a Line in a Buffer, and opens the Buffer if it has to. */
  show(serverId: string, buffer: string, message: ChatMessage): void;
  /** Shows a reply for another server in the Buffer you are in, named after that server. */
  showFrom(serverId: string, kind: MessageKind, text: string): void;
  /** Shows a reply when no Buffer is on screen, such as on the welcome screen. See IrcManager.addAppNotice. */
  showNotice(kind: MessageKind, text: string): void;
  /** The nick of a new server when /connect names none and no server is on screen. See IrcManager.welcomeNick. */
  welcomeNick(): string;
  /** /clear with no server: empties the notices. See IrcManager.addAppNotice. */
  clearNotices(): void;
  openBuffer(serverId: string, name: string): void;
  /** Closes a channel or DM: a channel is also left, with PART if connected. See IrcManager.close. */
  close(serverId: string, name: string, reason: string): void;
  /** Pins a channel or DM, or unpins it. False if it was pinned already, or not pinned. See IrcManager.pin. */
  pin(serverId: string, name: string): boolean;
  unpin(serverId: string, name: string): boolean;
  /** Closes a server for this run. See IrcManager.closeServer. */
  closeServer(serverId: string): boolean;
  /** /save: copies the server into the config file. The lines to show. See IrcManager.saveServer. */
  saveServer(serverId: string): { text: string; kind: MessageKind }[];
  /** /reload: makes the servers match the config file again. The lines to show. See IrcManager.reloadConfig. */
  reloadConfig(): { text: string; kind: MessageKind }[];
  /** /ignore and /unignore: the server's new ignore list, saved if honk can. The lines to show. See IrcManager.setIgnoreList. */
  setIgnoreList(serverId: string, list: string[]): { text: string; kind: MessageKind }[];
  /** The key honk knows for a channel it is not in: from a kick, or an irc:// link. See IrcManager.useKeys. */
  joinKey(serverId: string, channel: string): string | undefined;
  /** Joins these channels with these keys, by name, until honk is in them. */
  useKeys(serverId: string, keys: Readonly<Record<string, string>> | undefined): void;
  /** Brings back a server closed in this run, by host, without connecting. Its id, if there was one. See IrcManager.reopenServer. */
  reopenServer(target: ConnectTarget): string | undefined;
  /** Pins a server's certificate for this run, by the rule in trust.ts, without connecting. See IrcManager.trust. */
  trust(serverId: string, fingerprint: string): Pinning;
  /** Puts a Buffer on screen. */
  focus(serverId: string, name: string): void;
  /** You asked to join `channel`, so its JOIN puts it on screen. */
  joining(serverId: string, channel: string): void;
  /**
   * You asked for a reply that shows only when asked, by channel, nick or WHO mask. See
   * AskedReplies.
   *
   * - "topic": /topic, whose reply always shows, with who set it.
   * - "modes": the modes of a channel or of your nick (/mode, /umode, /raw MODE #honk):
   *   its 324 and 329, or the 221, show where you typed it.
   * - "bans", "excepts", "invex", "quiets": a list of a channel (/banlist, /mode b),
   *   which shows when it ends.
   * - "who", "whowas", "names": the commands of those names.
   */
  asking(serverId: string, kind: AskedKind, name: string): void;
  /** You typed /motd, so the whole MOTD shows, even one honk has seen. */
  askingMotd(serverId: string): void;
  /** You typed /away: its 306 reply shows `text`, "" to come back. */
  askingAway(serverId: string, text: string): void;
  /**
   * You send the CTCP `command` with `text` to `nick`, so its reply shows. What goes
   * between the \x01, such as "PING 1733061802123". See CtcpQueries.ask.
   */
  askingCtcp(serverId: string, nick: string, command: string, text: string): string;
  /** /dcc with its words: the lines to show. See Dcc.command. */
  dcc(serverId: string, words: readonly string[], text: string): { text: string; kind: MessageKind }[];
  /**
   * Sends `text` in a DCC chat Buffer and shows it. Undefined when `buffer` is not a
   * DCC chat; false when the chat ended (an error is shown). See IrcManager.dccSay.
   */
  dccSay(serverId: string, buffer: string, text: string, action: boolean): boolean | undefined;
  /** You sent REGISTER with `password`: on success, a reconnect logs in with it. See AccountRegistrations. */
  registering(serverId: string, password: string): void;
  /**
   * /join 0, confirmed: sends JOIN 0, which leaves every channel, and marks each one left
   * as /part does, so a reconnect does not join it again. See IrcManager.leaveAll.
   */
  leaveAll(serverId: string): void;
  /** The host of `nick`, if honk saw it in a channel. See UserLists.hostOf. */
  hostOf(serverId: string, nick: string): string | undefined;
  /** /cycle: PART and JOIN `channel` again, keeping its buffer. The reason as sent. See IrcManager.cycle. */
  cycle(serverId: string, channel: string, reason: string): string;
  /** The PRIVMSG parts of a chat line as they go out, or why it can't go out. */
  split(session: Session, target: string, kind: ChatKind, text: string): string[] | string;
  /** Shows your chat line and sends its parts. False (with an error shown) if it can't, as in a channel you were kicked from. */
  send(
    serverId: string,
    session: Session,
    target: string,
    kind: ChatKind,
    text: string,
    parts: readonly string[],
  ): boolean;
  /** The History requests of this server that wait for their reply. See history.ts. */
  pending(serverId: string): HistoryRequest[];
  /** Where the last History batch of a Buffer (by nameKey) reached back to. See askOlder. */
  historyEdge(serverId: string, key: string): HistoryEdge | undefined;
  connect(serverId: string): void;
  addServer(config: ServerConfig): void;
  disconnect(serverId: string, reason: string): void;
  disconnectAll(): void;
  startDemo(): void;
  /** Runs a command on a demo server. True if the demo handled it. See Demo.command. */
  demoCommand(
    cmd: string,
    args: string[],
    rest: string,
    server: ServerState,
    activeBuffer: string,
    reply: (text: string, kind?: MessageKind) => void,
  ): boolean;
  /** Tells React that the state changed. */
  emit(): void;
  /** You emptied Buffer `name` with /clear: honk must not fill it again from the Log. */
  cleared(serverId: string, name: string): void;
}

/** What a running command did so far: see Commands.outcome. */
type Outcome = "none" | "error" | "acted";

export class Commands {
  /** Per server, the masks /ignore -server sent SILENCE for, so /unignore takes them back. */
  private readonly silenced = new Map<string, Set<string>>();
  /**
   * The server where "/join 0" asked "Leave all N channels?". Only the very next
   * command can confirm it, with "/join 0" again on the same server.
   */
  private leaveAllAsked: string | undefined;
  /**
   * While a command runs: "error" once it showed an error, "acted" once it sent or
   * changed something. Only "error" refuses the line (#420): an error after the command
   * acted, such as a failed save of /ignore, does not.
   */
  private outcome: Outcome = "none";

  constructor(private readonly host: CommandHost) {}

  /** You sent a chat line: like any other command, it drops the question of "/join 0". */
  textSent(): void {
    this.leaveAllAsked = undefined;
  }

  /**
   * Runs a slash command. A line it can't send (InvalidLineError: too long, or a param
   * that would change the line's meaning) is said in the buffer you are in. Nothing a
   * command does throws to the screen.
   *
   * "refused": the command did nothing but show an error, so the input keeps the line
   * to fix. An error that comes from the server later does not count.
   *
   *   /kick           -> "Usage: /kick <nick> [reason]", and "refused"
   *   /topic Hi all   -> TOPIC sent, and undefined
   */
  run(line: string, on?: ActiveBuffer): "quit" | "refused" | void {
    this.outcome = "none";
    try {
      const result = this.runCommand(line, on);
      // runCommand sets the outcome, which TypeScript can't see here.
      return result ?? ((this.outcome as Outcome) === "error" ? "refused" : undefined);
    } catch (err) {
      const text =
        err instanceof InvalidLineError
          ? `Can't send that line: ${err.message}.`
          : `A bug in honk: /${line.split(" ")[0]} failed (${err instanceof Error ? err.message : String(err)}).`;
      this.replyTo(on, text, "error");
      return "refused";
    }
  }

  /**
   * Shows a command's reply in the buffer you are in. A command for another server (`on`)
   * names that server. With no buffer on screen, the reply goes to the welcome screen.
   */
  private replyTo(on: ActiveBuffer | undefined, text: string, kind: MessageKind): void {
    const active = this.host.active();
    const where = on ?? active;
    if (!where) this.host.showNotice(kind, text);
    else if (on && active && on.serverId !== active.serverId) this.host.showFrom(on.serverId, kind, text);
    else this.host.show(where.serverId, where.buffer, makeMessage(kind, text));
  }

  /** host.send said no, and showed why: nothing went out (#420). */
  private sent(ok: boolean): void {
    if (!ok) this.outcome = "error";
  }

  /**
   * /close and /part (`command`). Works offline too: a channel closed then is not rejoined.
   *
   *   /close #nothere   -> "No buffer named #nothere on lab."
   */
  private close(
    command: string,
    server: ServerState | undefined,
    name: string,
    reason: string,
    reply: (text: string, kind?: MessageKind) => void,
  ): void {
    if (name === STATUS_BUFFER) return reply(insideOnly(command), "error");
    if (!server) return reply(notConnectedText(server), "error");
    if (!hasBuffer(server, name)) return reply(`No buffer named ${name} on ${server.name}.`, "error");
    this.host.close(server.id, name, reason);
  }

  /** Pins a server's certificate (trust.ts); says why not, if not. */
  private trust(serverId: string, fingerprint: string, reply: (text: string, kind?: MessageKind) => void): Pinning["kind"] {
    const pinning = this.host.trust(serverId, fingerprint);
    if (pinning.kind === "refused") reply(pinning.text, "error");
    return pinning.kind;
  }

  /** Sends SILENCE -mask if /ignore -server sent SILENCE +mask on this server. */
  private unsilence(server: ServerState, session: Session | undefined, mask: string): void {
    const full = silenceMask(mask);
    if (session && this.silenced.get(server.id)?.delete(nameKey(full, casemappingOf(server)))) session.send("SILENCE", [`-${full}`]);
  }

  /**
   * A MODE that asks for something: no modes asks for the modes of a channel (324) or of
   * your nick (221), and list letters alone ask for those lists. Their replies then show.
   *
   *   MODE #honk  -> "modes"    MODE goose  -> "modes"    MODE #honk b  -> "bans"
   */
  private askingMode(server: ServerState, session: Session, target: string, modes: readonly string[]): void {
    if (target.includes(",")) return;
    const channel = isChannelName(target);
    if (modes.length === 0) {
      // Not someone else's nick: no 221 answers it.
      if (channel || sameNick(target, server.nick, casemappingOf(server))) this.host.asking(server.id, "modes", target);
      return;
    }
    if (channel) for (const kind of modeListsAsked(modes, session.isupport)) this.host.asking(server.id, kind, target);
  }

  /**
   * A line typed with /raw that asks for a reply: it then shows as it does for the
   * command of that name. A bouncer also sends some unasked, such as the modes when it
   * joins a channel again, and those do not show.
   *
   *   MODE #honk -> see askingMode    WHO #honk o -> "who"    WHOWAS bob -> "whowas"    NAMES #honk -> "names"
   */
  private askingRaw(server: ServerState, session: Session, line: string): void {
    const sent = parseMessage(line);
    const [target, ...more] = sent?.params ?? [];
    if (!sent || target === undefined) return;
    switch (sent.command) {
      case "MODE":
        return this.askingMode(server, session, target, more);
      case "WHO":
        // Also "WHO #honk o" (the operators). Not a WHOX "WHO #honk %nuh": its rows are 354, not 352.
        if (!more[0]?.startsWith("%")) this.host.asking(server.id, "who", target);
        return;
      case "WHOWAS":
        return this.host.asking(server.id, "whowas", target);
      case "NAMES":
        if (more.length === 0 && isChannelName(target) && !target.includes(",")) this.host.asking(server.id, "names", target);
        return;
    }
  }

  private runCommand(line: string, on?: ActiveBuffer): "quit" | void {
    const spaceIdx = line.indexOf(" ");
    const typed = (spaceIdx === -1 ? line : line.slice(0, spaceIdx)).toLowerCase();
    // An alias such as /j runs as its command: the table in commands.ts lists them.
    const cmd = findSlashCommand(typed)?.name ?? typed;
    const rest = spaceIdx === -1 ? "" : line.slice(spaceIdx + 1).trim();
    const args = rest ? rest.split(/\s+/) : [];

    const active = this.host.active();
    const target = on ?? active;
    const activeServerId = target?.serverId;
    const activeBuffer = target?.buffer ?? STATUS_BUFFER;
    const server = activeServerId ? this.host.server(activeServerId) : undefined;
    // Set while the server is registered, so a command can go out.
    const session = activeServerId ? this.host.session(activeServerId) : undefined;
    const reply = (text: string, kind: MessageKind = "system") => {
      if (kind === "error" && this.outcome === "none") this.outcome = "error";
      this.replyTo(on, text, kind);
    };

    // Any other command, even one that fails, drops the question of "/join 0".
    const leaveAllAsked = this.leaveAllAsked;
    this.leaveAllAsked = undefined;

    if (server && this.host.demoCommand(cmd, args, rest, server, activeBuffer, reply)) return;

    switch (cmd) {
      case "help": {
        if (args[0]) {
          const name = args[0].replace(/^\//, "");
          const c = findSlashCommand(name);
          if (!c) return reply(`No command /${name}. Type /help for the list.`, "error");
          reply(syntax(c));
          reply(`${description(c)}.`);
          if (c.aliases) reply(`Also: ${c.aliases.map((a) => `/${a}`).join(", ")}`);
          if (c.example) reply(`Example: ${c.example}`);
          return;
        }
        // One line per command. No padding: the chat column can be narrow, and padded
        // columns would wrap every line.
        reply("Commands:");
        for (const c of SLASH_COMMANDS) {
          reply(`${syntax(c)} - ${description(c)}`);
        }
        reply(helpFooter());
        return;
      }

      case "connect": {
        if (!args[0]) {
          if (server && server.config.host) {
            this.host.connect(server.id);
          } else {
            reply(`${usage("connect")} (TLS unless -notls or port 6667)`, "error");
          }
          return;
        }
        const target = parseConnectArgs(args);
        if (typeof target === "string") return reply(`${target} ${usage("connect")}`, "error");
        const { host, nick: nickArg, channels, fingerprint, keys } = target;

        // Reconnect a known server rather than replace its config (SASL, channels...).
        // The one you are on first: two ZNC networks can share a host and port.
        const matching = serversFor(this.host.servers(), target, (s) => s.config);
        const known = matching.find((s) => s.id === activeServerId) ?? matching[0];
        if (known) {
          const pinned = fingerprint ? this.trust(known.id, fingerprint, reply) : "same";
          if (pinned === "refused") return;
          // "-notls host port" on a TLS server keeps its settings (SASL, channels...).
          const toPlain = target.tls === false && resolvePort(known.config).tls;
          if (toPlain) known.config = { ...known.config, tls: false };
          this.host.focus(known.id, STATUS_BUFFER);
          this.host.useKeys(known.id, keys);
          const joins = mergeChannels(known.config.channels, channels);
          if (joins.length !== (known.config.channels ?? []).length) known.config = { ...known.config, channels: joins };
          // Connected, and only channels asked for: join them, with no reconnect.
          if (this.host.session(known.id) && channels.length > 0 && !nickArg && !toPlain && pinned === "same") {
            this.runCommand(`join ${channels.join(",")}`, { serverId: known.id, buffer: STATUS_BUFFER });
            return;
          }
          if (nickArg) known.config = { ...known.config, nick: nickArg };
          // A channel you closed earlier in this run joins again: you named it.
          for (const c of channels) this.host.joining(known.id, c);
          this.host.connect(known.id);
          return;
        }
        const reopened = this.host.reopenServer(target);
        if (reopened) {
          this.host.useKeys(reopened, keys);
          if (!fingerprint || this.trust(reopened, fingerprint, reply) !== "refused") this.host.connect(reopened);
          return;
        }

        const { port, tls } = resolvePort(target);
        const id = newServerId(host, port, (taken) => this.host.server(taken) !== undefined);
        this.host.addServer({
          id,
          name: host,
          host,
          port,
          tls,
          nick: nickArg || server?.nick || this.host.welcomeNick(),
          channels,
          // With a pin: connect once it is set.
          autoConnect: !fingerprint,
        });
        // Before the login, which joins the channels.
        this.host.useKeys(id, keys);
        if (fingerprint) {
          this.trust(id, fingerprint, reply);
          this.host.connect(id);
        }
        this.host.focus(id, STATUS_BUFFER);
        return;
      }

      case "save": {
        if (!server) return reply("There is no server to save here.", "error");
        for (const line of this.host.saveServer(server.id)) reply(line.text, line.kind);
        return;
      }

      case "reload": {
        for (const line of this.host.reloadConfig()) reply(line.text, line.kind);
        return;
      }

      case "trust": {
        if (!server?.config.host) {
          return reply("Connect to a server first: /trust pins the certificate of the server you are on.", "error");
        }
        if (!rest) return reply(usage("trust"), "error");
        // The whole rest: some dialogs show a fingerprint split by spaces.
        const fingerprint = parseFingerprint(rest);
        if (!fingerprint) return reply(`${rest} is not ${FINGERPRINT_EXAMPLE}. ${usage("trust")}`, "error");
        const pinned = this.trust(server.id, fingerprint, reply);
        // The same pin on a live connection: nothing changed, so no reconnect.
        if (pinned === "set" || (pinned === "same" && !this.host.isTrying(server.id))) this.host.connect(server.id);
        return;
      }

      case "disconnect": {
        if (activeServerId) {
          this.host.disconnect(activeServerId, rest || "Leaving");
        }
        return;
      }

      case "join": {
        if (!session || !server) return reply(notConnectedText(server), "error");
        // "/join" alone in a channel you are not in (kicked, or its join refused) joins it.
        const here = server.buffers[bufferKey(server, activeBuffer)];
        const rejoinHere = here?.kind === "channel" && !session.isIn(here.name);
        const words = args[0] ? args : rejoinHere ? [here.name] : [];
        if (!words[0]) return reply(usage("join"), "error");
        // "JOIN 0" leaves every channel, as in irssi and HexChat, so honk asks first.
        if (words[0] === "0") {
          const count = session.channels.length;
          if (count === 0) return reply(`You are in no channel on ${server.name}.`);
          if (leaveAllAsked === server.id) return this.host.leaveAll(server.id);
          this.leaveAllAsked = server.id;
          const channels = count === 1 ? session.channels[0]!.name : `all ${count} channels`;
          return reply(`Leave ${channels} on ${server.name}? Type /join 0 again to leave.`);
        }
        // "/join #a,#b keyA": the server sends one JOIN per channel.
        const keys = words[1]?.split(",") ?? [];

        const targets = words[0]
          .split(",")
          .filter(Boolean)
          .map((c) => (isChannelName(c) ? c : `#${c}`));
        // A channel you were kicked from, or one from an irc:// link, joins with its key,
        // unless you give another.
        const descriptions = targets.map((name, i) => {
          const key = keys[i] || this.host.joinKey(server.id, name);
          return key ? { name, key } : { name };
        });
        if (descriptions.length === 0) return reply(usage("join"), "error");
        for (const target of targets) {
          // Already in it: the server sends no JOIN, so switch now. Else wait for its JOIN,
          // also for a channel whose buffer is open (kicked, or its join refused).
          if (session.isIn(target)) {
            this.host.focus(server.id, target);
          } else {
            this.host.joining(server.id, target);
          }
        }
        // JOIN lines of at most 510 bytes and TARGMAX channels each (#164). The Session
        // keeps the keys, to rejoin after a reconnect (#165).
        const { refused } = session.join(descriptions);
        if (refused.length < descriptions.length) this.outcome = "acted";
        for (const r of refused) reply(`Can't join ${r.name}: ${r.reason}`, "error");
        return;
      }

      case "part": {
        const named = args[0] !== undefined && isChannelName(args[0]);
        const target = named ? args[0]! : activeBuffer;
        const reason = named ? args.slice(1).join(" ") : rest;
        return this.close("part", server, target, reason, reply);
      }

      case "close":
        // /close with no name in *status closes the server. "/close *status" does not.
        if (args[0] === undefined && activeBuffer === STATUS_BUFFER) {
          if (!server || !this.host.closeServer(server.id)) reply("There is no server to close here.", "error");
          return;
        }
        return this.close("close", server, args[0] ?? activeBuffer, "", reply);

      // The Buffer you are in, not one you name: a server id and a channel may both hold "@".
      case "pin":
      case "unpin": {
        if (!server) return reply(notConnectedText(server), "error");
        if (args.length > 0) return reply(`/${cmd} takes no name: it acts on the buffer you are in.`, "error");
        if (activeBuffer === STATUS_BUFFER) return reply(`${STATUS_BUFFER} cannot be pinned.`, "error");
        const name = bufferKey(server, activeBuffer);
        const here = server.buffers[name];
        if (here && !canPin(here)) return reply("A DCC chat cannot be pinned: it ends when its connection does.", "error");
        const done = cmd === "pin" ? this.host.pin(server.id, name) : this.host.unpin(server.id, name);
        if (!done) reply(`${name} is ${cmd === "pin" ? "already" : "not"} pinned.`);
        return;
      }

      case "msg":
      case "query": {
        if (!server || !activeServerId || !this.host.isTrying(activeServerId)) {
          return reply(notConnectedText(server), "error");
        }
        // Before registration nothing can be sent.
        if (!session && args.length > 1) {
          return reply(notConnectedText(server), "error");
        }
        const target = args[0];
        const text = args.slice(1).join(" ");
        if (!target)
          return reply(usage("msg"), "error");
        if (target.startsWith(":")) return reply(colonTargetText(target), "error");
        if (bufferKindFor(target) === "dcc") return reply(dccTargetText(target), "error");
        const parts = text && session ? this.host.split(session, target, "message", text) : [];
        if (typeof parts === "string") return reply(parts, "error");
        this.host.openBuffer(server.id, target);
        this.host.focus(server.id, target);
        if (text && session) this.sent(this.host.send(server.id, session, target, "message", text, parts));
        return;
      }

      case "me": {
        if (!rest) return reply(usage("me"), "error");
        // In a DCC chat, the action goes straight to the peer.
        const said = activeServerId ? this.host.dccSay(activeServerId, activeBuffer, rest, true) : undefined;
        if (said !== undefined) return this.sent(said);
        if (!session || !server) return reply(notConnectedText(server), "error");
        if (activeBuffer === STATUS_BUFFER) return reply(insideOnly("me"), "error");
        // Split like any line, each part a whole action (#162).
        const parts = this.host.split(session, activeBuffer, "action", rest);
        if (typeof parts === "string") return reply(parts, "error");
        this.sent(this.host.send(server.id, session, activeBuffer, "action", rest, parts));
        return;
      }

      case "notice": {
        if (!session || !server) return reply(notConnectedText(server), "error");
        const target = args[0];
        // The text as typed, with its inner spaces: "/notice #a  two  spaces".
        const text = target ? rest.slice(target.length).trimStart() : "";
        if (!target || !text) return reply(usage("notice"), "error");
        if (target.startsWith(":")) return reply(colonTargetText(target), "error");
        if (bufferKindFor(target) === "dcc") return reply(dccTargetText(target), "error");
        const parts = this.host.split(session, target, "notice", text);
        if (typeof parts === "string") return reply(parts, "error");
        // Like /msg: the Buffer of the target shows your notice, so it comes on screen.
        this.host.openBuffer(server.id, target);
        this.host.focus(server.id, target);
        this.sent(this.host.send(server.id, session, target, "notice", text, parts));
        return;
      }

      case "away": {
        if (!session || !server) return reply(notConnectedText(server), "error");
        const refused = tooLong(session, "AWAYLEN", "away message", rest);
        if (refused) return reply(refused, "error");
        // "AWAY" alone: you are back.
        this.host.askingAway(server.id, rest);
        session.send("AWAY", rest ? [rest] : []);
        return;
      }

      case "nick": {
        if (!session) return reply(notConnectedText(server), "error");
        if (!args[0]) return reply(usage("nick"), "error");
        const refused = tooLong(session, "NICKLEN", "nick", args[0]);
        if (refused) return reply(refused, "error");
        session.send("NICK", [args[0]]);
        return;
      }

      case "topic": {
        // "/topic -delete [#channel]" sends "TOPIC #channel :", which clears it, as in irssi.
        // A topic that is the word "-delete" alone goes out with /raw.
        const toDelete = topicToDelete(args);
        const channel = toDelete || activeBuffer;
        if (!activeServerId || !session || !isChannelName(channel)) {
          return reply(channelOnly("topic"), "error");
        }
        if (toDelete !== undefined) {
          session.send("TOPIC", [channel, ""]);
          return;
        }
        if (!rest) {
          this.host.asking(activeServerId, "topic", activeBuffer);
          session.send("TOPIC", [activeBuffer]);
          return;
        }
        const refused = tooLong(session, "TOPICLEN", "topic", rest);
        if (refused) return reply(refused, "error");
        const topic = session.fit("TOPIC", activeBuffer, rest);
        // Nothing fits: an empty TOPIC would clear the topic instead.
        if (!topic) return reply("Can't set that topic: the channel name leaves no room for it.", "error");
        session.send("TOPIC", [activeBuffer, topic]);
        if (topic !== rest) reply(cutNote("topic", topic));
        return;
      }

      case "mode": {
        if (!session || !server) return reply(notConnectedText(server), "error");
        // "/mode #rust +m" and "/mode goose +i" name their target. "/mode +m" and
        // "/mode b" (the ban list) are for the channel you are in: a word that starts
        // with + or - is modes, even though "+" also starts a channel name.
        const first = args[0];
        const named =
          first !== undefined &&
          !/^[+-]/.test(first) &&
          (isChannelName(first) || sameNick(first, server.nick, casemappingOf(server)));
        const target = named ? first : activeBuffer;
        if (!isChannelName(target) && !named) return reply(`${channelOnly("mode")} ${usage("mode")}`, "error");
        const modes = named ? args.slice(1) : args;
        this.askingMode(server, session, target, modes);
        session.send("MODE", [target, ...modes]);
        return;
      }

      case "banlist": {
        if (!session || !server) return reply(notConnectedText(server), "error");
        if (!isChannelName(activeBuffer)) return reply(channelOnly(cmd), "error");
        const kind = args.length === 0 ? "bans" : args.length === 1 ? modeListOfWord(args[0]!) : undefined;
        if (!kind) return reply(usage(cmd), "error");
        const letter = modeListLetter(kind, session.isupport);
        if (!letter) return reply(`${server.name} has no list of ${MODE_LISTS[kind].name}.`, "error");
        this.host.asking(server.id, kind, activeBuffer);
        session.send("MODE", [activeBuffer, `+${letter}`]);
        return;
      }

      case "umode": {
        if (!session || !server) return reply(notConnectedText(server), "error");
        // "/umode -i+w" changes them; "/umode" alone asks, and the 221 reply shows here.
        if (args.length === 0) this.host.asking(server.id, "modes", server.nick);
        session.send("MODE", [server.nick, ...args]);
        return;
      }

      case "op":
      case "deop":
      case "voice":
      case "devoice":
      case "ban":
      case "unban": {
        if (!session || !server) return reply(notConnectedText(server), "error");
        if (!isChannelName(activeBuffer)) return reply(channelOnly(cmd), "error");
        if (args.length === 0) return reply(usage(cmd), "error");
        const host = (nick: string) => this.host.hostOf(server.id, nick);
        const targets =
          cmd === "ban" ? args.map((a) => banMask(a, host(a))) : cmd === "unban" ? args.flatMap((a) => unbanMasks(a, host(a))) : args;
        // "/op a b c" is one line, "MODE #rust +ooo a b c", up to the server's MODES limit
        // and the length of a line.
        const room = session.room("MODE", activeBuffer);
        for (const params of modeLines(MODE_COMMANDS[cmd]!, targets, session.isupport.modesLimit, room)) {
          session.send("MODE", [activeBuffer, ...params]);
        }
        return;
      }

      case "kick":
      case "kickban": {
        if (!session || !server) return reply(notConnectedText(server), "error");
        if (!isChannelName(activeBuffer)) return reply(channelOnly(cmd), "error");
        const nick = args[0];
        if (!nick) return reply(usage(cmd), "error");
        // A mask names nobody to kick: /ban takes masks.
        if (cmd === "kickban" && isMask(nick)) return reply(`/kickban takes a nick, not a mask. ${usage(cmd)}`, "error");
        // The reason as typed, with its inner spaces. None: the server uses your nick.
        const reason = rest.slice(nick.length).trim();
        // Before the ban of /kickban: a refused kick must not leave a ban behind.
        const refused = tooLong(session, "KICKLEN", "kick reason", reason);
        if (refused) return reply(refused, "error");
        if (cmd === "kickban") {
          // The ban first, so they can't join again before it.
          session.send("MODE", [activeBuffer, "+b", banMask(nick, this.host.hostOf(server.id, nick))]);
        }
        const cut = reason && session.fit("KICK", `${activeBuffer} ${nick}`, reason);
        session.send("KICK", cut ? [activeBuffer, nick, cut] : [activeBuffer, nick]);
        if (cut !== reason) reply(cutNote("reason", cut));
        return;
      }

      case "cycle": {
        if (!session || !server) return reply(notConnectedText(server), "error");
        if (!isChannelName(activeBuffer)) return reply(channelOnly(cmd), "error");
        const sent = this.host.cycle(server.id, activeBuffer, rest);
        if (sent !== rest) reply(cutNote("reason", sent));
        return;
      }

      case "invite": {
        if (!session || !server) return reply(notConnectedText(server), "error");
        const [nick, named] = args;
        const channel = named ?? activeBuffer;
        // "/invite #help" has the channel where the nick goes.
        if (!nick || isChannelName(nick)) return reply(usage("invite"), "error");
        if (!isChannelName(channel)) return reply(`${channelOnly("invite")} ${usage("invite")}`, "error");
        session.send("INVITE", [nick, channel]);
        return;
      }

      case "ignore":
      case "unignore": {
        if (!server?.config.host) return reply("Connect to a server first: the ignore list is per server.", "error");
        const list = server.config.ignore ?? [];
        const mapping = casemappingOf(server);
        const save = (next: string[]) => {
          // The list changed, even if the config can't be saved.
          this.outcome = "acted";
          for (const line of this.host.setIgnoreList(server.id, next)) reply(line.text, line.kind);
        };
        if (cmd === "unignore") {
          const mask = args[0];
          if (!mask || args.length > 1) return reply(usage("unignore"), "error");
          const next = withoutMask(list, mask, mapping);
          if (next.length === list.length) {
            return reply(`${mask} is not on your ignore list for ${server.name}. Type /ignore to see the list.`, "error");
          }
          reply(`No longer ignoring ${mask} on ${server.name}.`);
          save(next);
          this.unsilence(server, session, mask);
          return;
        }
        const toServer = args.some((a) => a.toLowerCase() === "-server");
        const words = args.filter((a) => a.toLowerCase() !== "-server");
        if (words.length === 0) {
          if (toServer) return reply(usage("ignore"), "error");
          if (list.length === 0) return reply(`You ignore nobody on ${server.name}.`);
          reply(`You ignore on ${server.name}:`);
          for (const entry of list) reply(entry);
          return;
        }
        const entry = parseIgnoreEntry(words.join(" "));
        if (typeof entry === "string") return reply(`${entry} ${usage("ignore")}`, "error");
        // SILENCE knows no types: the server would drop all their messages, notices and invites.
        if (toServer && entry.types.length > 0) {
          return reply("-server drops all their messages, notices and invites, so give it no types.", "error");
        }
        const what = entry.types.length > 0 ? entry.types.join(", ") : "all their lines";
        reply(`Ignoring ${entry.mask} on ${server.name}: ${what}.`);
        save(withEntry(list, entry, mapping));
        // The new entry, with types or without -server, replaces one the server drops.
        if (!toServer) return this.unsilence(server, session, entry.mask);
        if (!session) return reply(notConnectedText(server), "error");
        if (!session.isupport.has("SILENCE")) return reply(`${server.name} has no SILENCE, so only honk hides their lines.`);
        const full = silenceMask(entry.mask);
        session.send("SILENCE", [`+${full}`]);
        const silenced = this.silenced.get(server.id) ?? new Set<string>();
        this.silenced.set(server.id, silenced.add(nameKey(full, mapping)));
        reply(`Asked ${server.name} to drop their messages too (SILENCE ${full}), until you disconnect.`);
        return;
      }

      case "motd": {
        if (!session || !server) return reply(notConnectedText(server), "error");
        this.host.askingMotd(server.id);
        session.send("MOTD", []);
        return;
      }

      case "knock": {
        if (!session || !server) return reply(notConnectedText(server), "error");
        const channel = args[0];
        if (!channel || !isChannelName(channel)) return reply(usage("knock"), "error");
        if (!session.isupport.has("KNOCK")) {
          return reply(`${server.name} does not offer KNOCK. To send it anyway, type /raw KNOCK ${channel}.`, "error");
        }
        // The message as typed, with its inner spaces.
        const message = rest.slice(channel.length).trim();
        const cut = message && session.fit("KNOCK", channel, message);
        session.send("KNOCK", cut ? [channel, cut] : [channel]);
        if (cut !== message) reply(cutNote("message", cut));
        return;
      }

      case "oper": {
        if (!session) return reply(notConnectedText(server), "error");
        const name = args[0];
        // The password as typed: it may hold spaces. The trace hides it (see redact).
        const password = name ? rest.slice(name.length).trim() : "";
        if (!name || !password) return reply(usage("oper"), "error");
        session.send("OPER", [name, password]);
        return;
      }

      case "setname": {
        if (!session || !server) return reply(notConnectedText(server), "error");
        if (!rest) return reply(usage("setname"), "error");
        if (!session.caps.has("setname")) {
          return reply(`${server.name} does not let you change your real name: it has no setname capability.`, "error");
        }
        // The server echoes SETNAME back, and honk shows it then; a refusal comes as FAIL SETNAME.
        this.host.asking(server.id, "realname", rest);
        session.send("SETNAME", [rest]);
        return;
      }

      case "who": {
        if (!session || !server) return reply(notConnectedText(server), "error");
        const mask = args[0] ?? (isChannelName(activeBuffer) ? activeBuffer : undefined);
        if (!mask) return reply(`Use /who inside a channel, or name a channel or a mask. ${usage("who")}`, "error");
        this.host.asking(server.id, "who", mask);
        session.send("WHO", [mask]);
        return;
      }

      case "whowas": {
        if (!session || !server) return reply(notConnectedText(server), "error");
        const nick = args[0];
        if (!nick) return reply(usage("whowas"), "error");
        if (nick.includes(",")) return reply(`/whowas looks up one nick. ${usage("whowas")}`, "error");
        this.host.asking(server.id, "whowas", nick);
        session.send("WHOWAS", [nick]);
        return;
      }

      case "names": {
        if (!session || !server) return reply(notConnectedText(server), "error");
        const channel = args[0] ?? activeBuffer;
        // NAMES with no channel lists every channel on the network, and "#a,#b" a reply per channel.
        if (!isChannelName(channel) || channel.includes(",")) {
          return reply(`Use /names inside a channel, or name one channel. ${usage("names")}`, "error");
        }
        this.host.asking(server.id, "names", channel);
        session.send("NAMES", [channel]);
        return;
      }

      case "whois": {
        if (!session) return reply(notConnectedText(server), "error");
        if (!args[0]) return reply(usage("whois"), "error");
        session.send("WHOIS", [args[0]]);
        return;
      }

      case "ctcp":
      case "ping": {
        if (!session || !server) return reply(notConnectedText(server), "error");
        const nick = args[0];
        const command = cmd === "ping" ? "PING" : args[1]?.toUpperCase();
        if (!nick || !command) return reply(usage(cmd), "error");
        // Not "#rust", "@#rust" (its ops) or "bob,alice": a reply from each would show as one nobody asked for.
        if (nick.includes(",") || isChannelName(nick) || statusTarget(nick, session.isupport.statusmsg)) {
          return reply(`/${cmd} asks one person, not a channel. ${usage(cmd)}`, "error");
        }
        if (nick.startsWith(":")) return reply(colonTargetText(nick), "error");
        if (command === "ACTION") return reply("Use /me to send an action.", "error");
        // The words after the command as typed, with their inner spaces. /ping sends none.
        // Not one regex for all of it: "\s*(.*)" can match the same spaces two ways, which
        // backtracks slowly on a long run of spaces (CodeQL js/polynomial-redos).
        const text = cmd === "ping" ? "" : rest.replace(/^\S+\s+\S+/, "").trimStart();
        session.send("PRIVMSG", [nick, `\x01${this.host.askingCtcp(server.id, nick, command, text)}\x01`]);
        return;
      }

      case "dcc": {
        if (!activeServerId) return;
        for (const line of this.host.dcc(activeServerId, args, rest)) reply(line.text, line.kind);
        return;
      }

      // draft/account-registration. Neither line, nor any reply, holds the password.
      case "register":
      case "verify": {
        if (!session || !server) return reply(notConnectedText(server), "error");
        if (!session.caps.has(ACCOUNT_REGISTRATION_CAP)) {
          return reply(`${server.name} does not let honk create an account. Its NickServ may: /msg NickServ HELP REGISTER`, "error");
        }
        if (cmd === "verify") {
          if (args.length !== 2) return reply(usage("verify"), "error");
          session.send("VERIFY", args);
          return;
        }
        if (!session.passwordSafe) {
          return reply(`The connection to ${server.name} has no TLS, so honk will not send a password on it. Connect with TLS first.`, "error");
        }
        const params = registerParams(rest, session.caps.offered.get(ACCOUNT_REGISTRATION_CAP) ?? "");
        if (typeof params === "string") return reply(params, "error");
        // Only a line that went out gets an answer that may use its password.
        if (session.send("REGISTER", params)) this.host.registering(server.id, params[2]!);
        return;
      }

      case "raw": {
        if (!session) return reply(notConnectedText(server), "error");
        if (!rest) return reply(usage("raw"), "error");
        // The line as typed: "/raw PRIVMSG #a :hi there" goes out as it is. A line it
        // can't send is said by Commands.run.
        session.sendRaw(rest);
        if (server) this.askingRaw(server, session, rest);
        return;
      }

      case "history": {
        if (!session || !server) return reply(notConnectedText(server), "error");
        if (!session.caps.has("draft/chathistory")) {
          return reply("This server does not keep history, so /history can't load older messages.", "error");
        }
        if (activeBuffer === STATUS_BUFFER) {
          return reply(insideOnly("history"), "error");
        }
        if (!viaServer(bufferKindFor(activeBuffer))) {
          return reply("A DCC chat goes straight between two people: no server keeps its history.", "error");
        }
        const wanted = Math.min(200, Math.max(1, Number(args[0]) || 50));
        const buf = server.buffers[activeBuffer];
        // Older lines past the cap would be fetched and then trimmed right away.
        // When the request must shrink, the notice below takes one line of the room too.
        const room = MAX_MESSAGES_WITH_HISTORY - (buf?.messages.length ?? 0);
        const limit = wanted <= room ? wanted : room - 1;
        if (limit <= 0) {
          return reply(
            `Scrollback is full (${MAX_MESSAGES_WITH_HISTORY} lines). Use /clear to start over.`,
            "error",
          );
        }
        if (limit < wanted) {
          reply(
            `Fetching only ${limit} lines: scrollback holds at most ${MAX_MESSAGES_WITH_HISTORY}.`,
          );
        }
        const pending = this.host.pending(server.id);
        const key = nameKey(activeBuffer, casemappingOf(server));
        askOlder(session, pending, activeBuffer, key, buf?.messages ?? [], limit, this.host.historyEdge(server.id, key));
        return;
      }

      case "clear": {
        // On the welcome screen: the Lines under its frame.
        if (!server) return this.host.clearNotices();
        const buf = server.buffers[activeBuffer];
        if (!buf) return;
        putBuffer(server, activeBuffer, { ...buf, messages: [], messageLimit: undefined, scrollbackFull: undefined });
        this.host.cleared(server.id, activeBuffer);
        this.host.emit();
        return;
      }

      case "demo": {
        this.host.startDemo();
        return;
      }

      case "quit": {
        this.host.disconnectAll();
        return "quit";
      }

      default:
        reply(
          `/${cmd} is not a command. Type /help to list the commands.`,
          "error",
        );
    }
  }
}

/**
 * The last line of /help: "Press Ctrl+K for the omnibox, then ? to see what it does.
 * Ctrl+F searches your chat logs.", naming the keys in use.
 */
function helpFooter(): string {
  const omnibox = keyName("omnibox");
  const press = omnibox ? `Press ${omnibox} for the omnibox, then ? to see what it does. ` : "";
  return `${press}${keyOr("search")} searches your chat logs.`;
}

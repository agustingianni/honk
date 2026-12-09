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
import {
  bufferKey,
  canPin,
  findBuffer,
  hasBuffer,
  MAX_MESSAGES_WITH_HISTORY,
  makeMessage,
  putBuffer,
  nameOfKey,
} from "./buffers.ts";
import {
  banMask,
  channelOnly,
  description,
  findSlashCommand,
  insideOnly,
  isMask,
  modeLines,
  SERVICE_COMMANDS,
  SLASH_COMMANDS,
  syntax,
  parseTopic,
  unbanMasks,
  usage,
} from "./commands.ts";
import type { AskedKind } from "./askedReplies.ts";
import { hasMask, parseIgnoreEntry, silenceMask, withEntry, withoutMask } from "./ignore.ts";
import { MODE_LISTS, modeListLetter, modeListsAsked, modeListOfWord } from "./modeLists.ts";
import { ANY_CHANTYPES, bufferKindFor, casemappingOf, chantypesOf, isChannelName, isDccName, isOneChannel, sameNick, STATUS_BUFFER, STATUS_KEY, statusTarget, viaServer } from "./names.ts";
import { nameKey } from "./protocol/casemapping.ts";
import { byteLength, InvalidLineError, type Session } from "./protocol/index.ts";
import { parseMessage } from "./protocol/message.ts";
import { keyName, keyOr } from "../keys.ts";
import type { ActiveBuffer, BufferName, ChatMessage, MessageKind, ServerConfig, ServerState } from "../types.ts";
import { command } from "./messageLines.ts";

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

/** The ranks that /op, /halfop and /voice give, by mode letter, as a refusal names them: "lab has no halfops." */
const RANK_NAMES: Readonly<Record<string, string>> = { o: "operators", h: "halfops", v: "voice" };

/** The mode each of /op, /deop, /halfop, /dehalfop, /voice, /devoice and /ban, /unban gives or takes. */
const MODE_COMMANDS: Readonly<Record<string, string>> = {
  op: "+o",
  deop: "-o",
  halfop: "+h",
  dehalfop: "-h",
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
  /** /update: asks GitHub for the latest release. The lines to show. See IrcManager.checkForUpdate. */
  checkForUpdate(): Promise<{ text: string; kind: MessageKind }[]>;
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
  /** You typed /nick: honk no longer takes your configured nick back (#469). */
  typedNick(serverId: string): void;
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
  split(session: Session, target: BufferName, kind: ChatKind, text: string): string[] | string;
  /** Shows your chat line and sends its parts. False (with an error shown) if it can't, as in a channel you were kicked from. */
  send(
    serverId: string,
    session: Session,
    target: BufferName,
    kind: ChatKind,
    text: string,
    parts: readonly string[],
  ): boolean;
  /** A /history: asks the server's History for Lines older than those of `target` on screen. See askOlder in history.ts. */
  askOlder(serverId: string, session: Session, target: BufferName, messages: readonly ChatMessage[], limit: number): void;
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

export class Commands {
  /** Per server, the masks /ignore -server sent SILENCE for, so /unignore takes them back. */
  private readonly silenced = new Map<string, Set<string>>();
  /**
   * The server where "/join 0" asked "Leave all N channels?". Only the very next
   * command can confirm it, with "/join 0" again on the same server.
   */
  private leaveAllAsked: string | undefined;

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
   *
   * `unattended`: nobody typed it, such as a line of a server's "onConnect" (#363). Its
   * replies and errors show in `on`, even when another Buffer is on screen, and it puts
   * no Buffer on screen: "/msg bot hi" opens the bot DM but leaves you where you are. It
   * leaves your question of "/join 0" as it was, and refuses its own "/join 0".
   */
  run(line: string, on?: ActiveBuffer, unattended = false): "quit" | "refused" | void {
    try {
      return this.runCommand(line, on, unattended);
    } catch (err) {
      const text =
        err instanceof InvalidLineError
          ? `Can't send that line: ${err.message}.`
          : `A bug in honk: /${line.split(" ")[0]} failed (${err instanceof Error ? err.message : String(err)}).`;
      this.replyTo(on, text, "error", unattended);
      return "refused";
    }
  }

  /**
   * Shows a command's reply in the buffer you are in. A command for another server (`on`)
   * names that server, unless the command runs `unattended`: then the reply goes to `on`.
   * With no buffer on screen, the reply goes to the welcome screen.
   */
  private replyTo(on: ActiveBuffer | undefined, text: string, kind: MessageKind, unattended: boolean): void {
    const active = this.host.active();
    const where = on ?? active;
    if (!where) this.host.showNotice(kind, text);
    else if (on && active && on.serverId !== active.serverId && !unattended) this.host.showFrom(on.serverId, kind, text);
    else this.host.show(where.serverId, where.buffer, makeMessage(kind, text));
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
    refuse: (text: string) => "refused",
  ): "refused" | void {
    if (name === STATUS_BUFFER) return refuse(insideOnly(command));
    if (!server) return refuse(notConnectedText(server));
    if (!hasBuffer(server, name)) return refuse(`No buffer named ${name} on ${server.name}.`);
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
  private askingMode(server: ServerState, session: Session, target: BufferName, modes: readonly string[]): void {
    if (target.includes(",")) return;
    const channel = isChannelName(target, server.chantypes);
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
        if (more.length === 0 && isOneChannel(target, server.chantypes)) this.host.asking(server.id, "names", target);
        return;
    }
  }

  private runCommand(line: string, on: ActiveBuffer | undefined, unattended: boolean): "quit" | "refused" | void {
    const spaceIdx = line.indexOf(" ");
    const typed = (spaceIdx === -1 ? line : line.slice(0, spaceIdx)).toLowerCase();
    // An alias such as /j runs as its command: the table in commands.ts lists them.
    const cmd = findSlashCommand(typed)?.name ?? typed;
    const rest = spaceIdx === -1 ? "" : line.slice(spaceIdx + 1).trim();
    const args = rest ? rest.split(/\s+/) : [];

    const active = this.host.active();
    const target = on ?? active;
    const activeServerId = target?.serverId;
    const server = activeServerId ? this.host.server(activeServerId) : undefined;
    // The Buffer's name, as the server and you spell it: `target` holds its key.
    const activeBuffer = target ? nameOfKey(server, target.buffer) : STATUS_BUFFER;
    // Which names are channels on this server: CHANTYPES, or "#&" before its 005 (#370).
    const chantypes = chantypesOf(server);
    const isChannel = (name: string) => isChannelName(name, chantypes);
    // Set while the server is registered, so a command can go out.
    const session = activeServerId ? this.host.session(activeServerId) : undefined;
    const reply = (text: string, kind: MessageKind = "system") => this.replyTo(on, text, kind, unattended);
    // Put a Buffer on screen, now or when its JOIN comes: only for a command you typed.
    const focus = (serverId: string, name: string) => {
      if (!unattended) this.host.focus(serverId, name);
    };
    const joining = (serverId: string, channel: string) => {
      if (!unattended) this.host.joining(serverId, channel);
    };
    // An error that stops the command before it sends or changes anything: the input
    // keeps the line to fix (#420). An error after the command acted is a plain reply.
    const refuse = (text: string) => {
      reply(text, "error");
      return "refused" as const;
    };

    // Any other command you type, even one that fails, drops the question of "/join 0".
    const leaveAllAsked = unattended ? undefined : this.leaveAllAsked;
    if (!unattended) this.leaveAllAsked = undefined;

    if (server && this.host.demoCommand(cmd, args, rest, server, activeBuffer, reply)) return;

    switch (cmd) {
      case "help": {
        if (args[0]) {
          const name = args[0].replace(/^\//, "");
          const c = findSlashCommand(name);
          if (!c) return refuse(`No command /${name}. Type /help for the list.`);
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
            return refuse(`${usage("connect")} (TLS unless -notls or port 6667)`);
          }
          return;
        }
        const target = parseConnectArgs(args);
        if (typeof target === "string") return refuse(`${target} ${usage("connect")}`);
        const { host, nick: nickArg, channels, fingerprint, keys } = target;

        // Reconnect a known server rather than replace its config (SASL, channels...).
        // The one you are on first: two ZNC networks can share a host and port.
        const matching = serversFor(this.host.servers(), target, (s) => s.config);
        const known = matching.find((s) => s.id === activeServerId) ?? matching[0];
        if (known) {
          const pinned = fingerprint ? this.trust(known.id, fingerprint, reply) : "same";
          if (pinned === "refused") return "refused";
          // "-notls host port" on a TLS server keeps its settings (SASL, channels...).
          const toPlain = target.tls === false && resolvePort(known.config).tls;
          if (toPlain) known.config = { ...known.config, tls: false };
          focus(known.id, STATUS_BUFFER);
          this.host.useKeys(known.id, keys);
          const joins = mergeChannels(known.config.channels, channels);
          if (joins.length !== (known.config.channels ?? []).length) known.config = { ...known.config, channels: joins };
          // Connected, and only channels asked for: join them, with no reconnect.
          if (this.host.session(known.id) && channels.length > 0 && !nickArg && !toPlain && pinned === "same") {
            this.runCommand(`join ${channels.join(",")}`, { serverId: known.id, buffer: STATUS_KEY }, unattended);
            return;
          }
          if (nickArg) known.config = { ...known.config, nick: nickArg };
          // A channel you closed earlier in this run joins again: you named it.
          for (const c of channels) joining(known.id, c);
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
        focus(id, STATUS_BUFFER);
        return;
      }

      case "save": {
        if (!server) return refuse("There is no server to save here.");
        for (const line of this.host.saveServer(server.id)) reply(line.text, line.kind);
        return;
      }

      // The Client runs /reload (App catches it): it reloads its own settings, then the
      // Core's. Only a line no one typed, such as a server's login commands, gets here.
      case "reload":
        return refuse("/reload runs only when you type it, not from onConnect.");

      case "update": {
        // It asks GitHub even with HONK_NO_UPDATE_CHECK set, so only a line you type may run it.
        if (unattended) return refuse("/update runs only when you type it, not from onConnect.");
        // GitHub answers within a few seconds. The buffer you typed it in may be closed
        // by then, so the answer goes to the buffer on screen then.
        const late = (text: string, kind: MessageKind) => this.replyTo(undefined, text, kind, false);
        this.host.checkForUpdate().then(
          (lines) => {
            for (const line of lines) late(line.text, line.kind);
          },
          (err: unknown) => late(`Could not check for updates: ${(err as Error).message}`, "error"),
        );
        return;
      }

      case "trust": {
        if (!server?.config.host) {
          return refuse("Connect to a server first: /trust pins the certificate of the server you are on.");
        }
        // Alone, it pins the certificate the last attempt rejected, which the error showed.
        if (!rest && !server.rejectedFingerprint) {
          return refuse(`honk has no rejected certificate of ${server.config.host} to trust. ${usage("trust")}`);
        }
        // The whole rest: some dialogs show a fingerprint split by spaces.
        const fingerprint = rest ? parseFingerprint(rest) : server.rejectedFingerprint;
        if (!fingerprint) return refuse(`${rest} is not ${FINGERPRINT_EXAMPLE}. ${usage("trust")}`);
        const pinned = this.trust(server.id, fingerprint, reply);
        if (pinned === "refused") return "refused";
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
        if (!session || !server) return refuse(notConnectedText(server));
        // "/join" alone in a channel you are not in (kicked, or its join refused) joins it.
        const here = server.buffers[bufferKey(server, activeBuffer)];
        const rejoinHere = here?.kind === "channel" && !session.isIn(here.name);
        const words = args[0] ? args : rejoinHere ? [here.name] : [];
        if (!words[0]) return refuse(usage("join"));
        // "JOIN 0" leaves every channel, as in irssi and HexChat, so honk asks first.
        if (words[0] === "0") {
          // Only you can answer its question, so nobody's line leaves every channel.
          if (unattended) return refuse("/join 0 asks you first, so it does not run from onConnect.");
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
          // A name with any channel prefix goes out as typed: only "foo" becomes "#foo".
          .map((c) => (isChannelName(c, ANY_CHANTYPES) ? c : `#${c}`));
        // A channel you were kicked from, or one from an irc:// link, joins with its key,
        // unless you give another.
        const descriptions = targets.map((name, i) => {
          const key = keys[i] || this.host.joinKey(server.id, name);
          return key ? { name, key } : { name };
        });
        if (descriptions.length === 0) return refuse(usage("join"));
        for (const target of targets) {
          // Already in it: the server sends no JOIN, so switch now. Else wait for its JOIN,
          // also for a channel whose buffer is open (kicked, or its join refused).
          if (session.isIn(target)) {
            focus(server.id, target);
          } else {
            joining(server.id, target);
          }
        }
        // JOIN lines of at most 510 bytes and TARGMAX channels each (#164). The Session
        // keeps the keys, to rejoin after a reconnect (#165).
        const { refused } = session.join(descriptions);
        for (const r of refused) reply(`Can't join ${r.name}: ${r.reason}`, "error");
        // Every channel refused: no JOIN went out.
        if (refused.length === descriptions.length) return "refused";
        return;
      }

      case "part": {
        const named = args[0] !== undefined && isChannel(args[0]);
        const target = named ? args[0]! : activeBuffer;
        const reason = named ? args.slice(1).join(" ") : rest;
        return this.close("part", server, target, reason, refuse);
      }

      case "close":
        // /close with no name in *status closes the server. "/close *status" does not.
        if (args[0] === undefined && activeBuffer === STATUS_BUFFER) {
          if (!server || !this.host.closeServer(server.id)) return refuse("There is no server to close here.");
          return;
        }
        return this.close("close", server, args[0] ?? activeBuffer, "", refuse);

      // The Buffer you are in, not one you name: a server id and a channel may both hold "@".
      case "pin":
      case "unpin": {
        if (!server) return refuse(notConnectedText(server));
        if (args.length > 0) return refuse(`/${cmd} takes no name: it acts on the buffer you are in.`);
        if (activeBuffer === STATUS_BUFFER) return refuse(`${STATUS_BUFFER} cannot be pinned.`);
        const name = bufferKey(server, activeBuffer);
        const here = server.buffers[name];
        if (here && !canPin(here)) return refuse("A DCC chat cannot be pinned: it ends when its connection does.");
        const done = cmd === "pin" ? this.host.pin(server.id, name) : this.host.unpin(server.id, name);
        if (!done) reply(`${activeBuffer} is ${cmd === "pin" ? "already" : "not"} pinned.`);
        return;
      }

      case "ns":
      case "cs":
        // "/ns identify goose pw" is "/msg NickServ identify goose pw".
        if (!rest) return refuse(usage(cmd));
        return this.runCommand(`msg ${SERVICE_COMMANDS[cmd]} ${rest}`, on, unattended);

      case "msg":
      case "query": {
        if (!server || !activeServerId || !this.host.isTrying(activeServerId)) {
          return refuse(notConnectedText(server));
        }
        // Before registration nothing can be sent.
        if (!session && args.length > 1) {
          return refuse(notConnectedText(server));
        }
        const target = args[0];
        const text = args.slice(1).join(" ");
        if (!target)
          return refuse(usage("msg"));
        if (target.startsWith(":")) return refuse(colonTargetText(target));
        if (isDccName(target)) return refuse(dccTargetText(target));
        const parts = text && session ? this.host.split(session, target, "message", text) : [];
        if (typeof parts === "string") return refuse(parts);
        this.host.openBuffer(server.id, target);
        focus(server.id, target);
        if (text && session && !this.host.send(server.id, session, target, "message", text, parts)) return "refused";
        return;
      }

      case "me": {
        if (!rest) return refuse(usage("me"));
        // In a DCC chat, the action goes straight to the peer.
        const said = activeServerId ? this.host.dccSay(activeServerId, activeBuffer, rest, true) : undefined;
        if (said !== undefined) return said ? undefined : "refused";
        if (!session || !server) return refuse(notConnectedText(server));
        if (activeBuffer === STATUS_BUFFER) return refuse(insideOnly("me"));
        // Split like any line, each part a whole action (#162).
        const parts = this.host.split(session, activeBuffer, "action", rest);
        if (typeof parts === "string") return refuse(parts);
        if (!this.host.send(server.id, session, activeBuffer, "action", rest, parts)) return "refused";
        return;
      }

      case "notice": {
        if (!session || !server) return refuse(notConnectedText(server));
        const target = args[0];
        // The text as typed, with its inner spaces: "/notice #a  two  spaces".
        const text = target ? rest.slice(target.length).trimStart() : "";
        if (!target || !text) return refuse(usage("notice"));
        if (target.startsWith(":")) return refuse(colonTargetText(target));
        if (isDccName(target)) return refuse(dccTargetText(target));
        const parts = this.host.split(session, target, "notice", text);
        if (typeof parts === "string") return refuse(parts);
        // Like /msg: the Buffer of the target shows your notice, so it comes on screen.
        this.host.openBuffer(server.id, target);
        focus(server.id, target);
        if (!this.host.send(server.id, session, target, "notice", text, parts)) return "refused";
        return;
      }

      case "away": {
        if (!session || !server) return refuse(notConnectedText(server));
        const refused = tooLong(session, "AWAYLEN", "away message", rest);
        if (refused) return refuse(refused);
        // "AWAY" alone: you are back.
        this.host.askingAway(server.id, rest);
        session.send("AWAY", rest ? [rest] : []);
        return;
      }

      case "nick": {
        if (!session) return refuse(notConnectedText(server));
        if (!args[0]) return refuse(usage("nick"));
        const refused = tooLong(session, "NICKLEN", "nick", args[0]);
        if (refused) return refuse(refused);
        if (server) this.host.typedNick(server.id);
        session.send("NICK", [args[0]]);
        return;
      }

      case "topic": {
        // -delete sends "TOPIC #channel :", which clears it, as in irssi. A topic that is
        // the word "-delete" alone goes out with /raw.
        const parsed = parseTopic(args, rest, chantypes);
        const channel = parsed.channel || activeBuffer;
        if (!activeServerId || !session || !isChannel(channel)) {
          return refuse(channelOnly("topic"));
        }
        if (parsed.kind === "delete") {
          session.send("TOPIC", [channel, ""]);
          return;
        }
        if (parsed.kind === "show") {
          this.host.asking(activeServerId, "topic", channel);
          session.send("TOPIC", [channel]);
          return;
        }
        const refused = tooLong(session, "TOPICLEN", "topic", parsed.text);
        if (refused) return refuse(refused);
        const topic = session.fit("TOPIC", channel, parsed.text);
        // Nothing fits: an empty TOPIC would clear the topic instead.
        if (!topic) return refuse("Can't set that topic: the channel name leaves no room for it.");
        session.send("TOPIC", [channel, topic]);
        if (topic !== parsed.text) reply(cutNote("topic", topic));
        return;
      }

      case "mode": {
        if (!session || !server) return refuse(notConnectedText(server));
        // "/mode #rust +m" and "/mode goose +i" name their target. "/mode +m" and
        // "/mode b" (the ban list) are for the channel you are in: a word that starts
        // with + or - is modes, even though "+" also starts a channel name.
        const first = args[0];
        const named =
          first !== undefined &&
          !/^[+-]/.test(first) &&
          (isChannel(first) || sameNick(first, server.nick, casemappingOf(server)));
        const target = named ? first : activeBuffer;
        if (!isChannel(target) && !named) return refuse(`${channelOnly("mode")} ${usage("mode")}`);
        const modes = named ? args.slice(1) : args;
        this.askingMode(server, session, target, modes);
        session.send("MODE", [target, ...modes]);
        return;
      }

      case "banlist": {
        if (!session || !server) return refuse(notConnectedText(server));
        if (!isChannel(activeBuffer)) return refuse(channelOnly(cmd));
        const kind = args.length === 0 ? "bans" : args.length === 1 ? modeListOfWord(args[0]!) : undefined;
        if (!kind) return refuse(usage(cmd));
        const letter = modeListLetter(kind, session.isupport);
        if (!letter) return refuse(`${server.name} has no list of ${MODE_LISTS[kind].name}.`);
        this.host.asking(server.id, kind, activeBuffer);
        session.send("MODE", [activeBuffer, `+${letter}`]);
        return;
      }

      case "umode": {
        if (!session || !server) return refuse(notConnectedText(server));
        // "/umode -i+w" changes them; "/umode" alone asks, and the 221 reply shows here.
        if (args.length === 0) this.host.asking(server.id, "modes", server.nick);
        session.send("MODE", [server.nick, ...args]);
        return;
      }

      case "op":
      case "deop":
      case "halfop":
      case "dehalfop":
      case "voice":
      case "devoice":
      case "ban":
      case "unban": {
        if (!session || !server) return refuse(notConnectedText(server));
        if (!isChannel(activeBuffer)) return refuse(channelOnly(cmd));
        // A rank the server does not have, such as halfops on many: PREFIX lists them.
        // Before the usage, since adding a nick would not help.
        const letter = MODE_COMMANDS[cmd]![1]!;
        const rank = RANK_NAMES[letter];
        if (rank && !session.isupport.prefixModes.includes(letter)) return refuse(`${server.name} has no ${rank}.`);
        if (args.length === 0) return refuse(usage(cmd));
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
        if (!session || !server) return refuse(notConnectedText(server));
        if (!isChannel(activeBuffer)) return refuse(channelOnly(cmd));
        const nick = args[0];
        if (!nick) return refuse(usage(cmd));
        // A mask names nobody to kick: /ban takes masks.
        if (cmd === "kickban" && isMask(nick)) return refuse(`/kickban takes a nick, not a mask. ${usage(cmd)}`);
        // The reason as typed, with its inner spaces. None: the server uses your nick.
        const reason = rest.slice(nick.length).trim();
        // Before the ban of /kickban: a refused kick must not leave a ban behind.
        const refused = tooLong(session, "KICKLEN", "kick reason", reason);
        if (refused) return refuse(refused);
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
        if (!session || !server) return refuse(notConnectedText(server));
        if (!isChannel(activeBuffer)) return refuse(channelOnly(cmd));
        const sent = this.host.cycle(server.id, activeBuffer, rest);
        if (sent !== rest) reply(cutNote("reason", sent));
        return;
      }

      case "invite": {
        if (!session || !server) return refuse(notConnectedText(server));
        const [nick, named] = args;
        const channel = named ?? activeBuffer;
        // "/invite #help" has the channel where the nick goes.
        if (!nick || isChannel(nick)) return refuse(usage("invite"));
        if (!isChannel(channel)) return refuse(`${channelOnly("invite")} ${usage("invite")}`);
        session.send("INVITE", [nick, channel]);
        return;
      }

      case "ignore":
      case "unignore": {
        if (!server?.config.host) return refuse("Connect to a server first: the ignore list is per server.");
        const list = server.config.ignore ?? [];
        const mapping = casemappingOf(server);
        const save = (next: string[]) => {
          for (const line of this.host.setIgnoreList(server.id, next)) reply(line.text, line.kind);
        };
        if (cmd === "unignore") {
          const mask = args[0];
          if (!mask || args.length > 1) return refuse(usage("unignore"));
          if (!hasMask(list, mask, mapping)) {
            return refuse(`${mask} is not on your ignore list for ${server.name}. Type /ignore to see the list.`);
          }
          reply(`No longer ignoring ${mask} on ${server.name}.`);
          save(withoutMask(list, mask, mapping));
          this.unsilence(server, session, mask);
          return;
        }
        const toServer = args.some((a) => a.toLowerCase() === "-server");
        const words = args.filter((a) => a.toLowerCase() !== "-server");
        if (words.length === 0) {
          if (toServer) return refuse(usage("ignore"));
          if (list.length === 0) return reply(`You ignore nobody on ${server.name}.`);
          reply(`You ignore on ${server.name}:`);
          for (const entry of list) reply(entry);
          return;
        }
        const entry = parseIgnoreEntry(words.join(" "));
        if (typeof entry === "string") return refuse(`${entry} ${usage("ignore")}`);
        // SILENCE knows no types: the server would drop all their messages, notices and invites.
        if (toServer && entry.types.length > 0) {
          return refuse("-server drops all their messages, notices and invites, so give it no types.");
        }
        const what = entry.types.length > 0 ? entry.types.join(", ") : "all their lines";
        reply(`Ignoring ${entry.mask} on ${server.name}: ${what}.`);
        save(withEntry(list, entry, mapping));
        // The new entry, with types or without -server, replaces one the server drops.
        if (!toServer) return this.unsilence(server, session, entry.mask);
        // The ignore is set already: this error does not refuse the line.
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
        if (!session || !server) return refuse(notConnectedText(server));
        this.host.askingMotd(server.id);
        session.send("MOTD", []);
        return;
      }

      case "knock": {
        if (!session || !server) return refuse(notConnectedText(server));
        const channel = args[0];
        if (!channel || !isChannel(channel)) return refuse(usage("knock"));
        if (!session.isupport.has("KNOCK")) {
          return refuse(`${server.name} does not offer KNOCK.\nTo send it anyway, type:` + command(`/raw KNOCK ${channel}`));
        }
        // The message as typed, with its inner spaces.
        const message = rest.slice(channel.length).trim();
        const cut = message && session.fit("KNOCK", channel, message);
        session.send("KNOCK", cut ? [channel, cut] : [channel]);
        if (cut !== message) reply(cutNote("message", cut));
        return;
      }

      case "oper": {
        if (!session) return refuse(notConnectedText(server));
        const name = args[0];
        // The password as typed: it may hold spaces. The trace hides it (see redact).
        const password = name ? rest.slice(name.length).trim() : "";
        if (!name || !password) return refuse(usage("oper"));
        session.send("OPER", [name, password]);
        return;
      }

      case "setname": {
        if (!session || !server) return refuse(notConnectedText(server));
        if (!rest) return refuse(usage("setname"));
        if (!session.caps.has("setname")) {
          return refuse(`${server.name} does not let you change your real name: it has no setname capability.`);
        }
        // The server echoes SETNAME back, and honk shows it then; a refusal comes as FAIL SETNAME.
        this.host.asking(server.id, "realname", rest);
        session.send("SETNAME", [rest]);
        return;
      }

      case "who": {
        if (!session || !server) return refuse(notConnectedText(server));
        const mask = args[0] ?? (isChannel(activeBuffer) ? activeBuffer : undefined);
        if (!mask) return refuse(`Use /who inside a channel, or name a channel or a mask. ${usage("who")}`);
        this.host.asking(server.id, "who", mask);
        session.send("WHO", [mask]);
        return;
      }

      case "whowas": {
        if (!session || !server) return refuse(notConnectedText(server));
        const nick = args[0];
        if (!nick) return refuse(usage("whowas"));
        if (nick.includes(",")) return refuse(`/whowas looks up one nick. ${usage("whowas")}`);
        this.host.asking(server.id, "whowas", nick);
        session.send("WHOWAS", [nick]);
        return;
      }

      case "names": {
        if (!session || !server) return refuse(notConnectedText(server));
        const channel = args[0] ?? activeBuffer;
        // NAMES with no channel lists every channel on the network, and "#a,#b" a reply per channel.
        if (!isOneChannel(channel, chantypes)) {
          return refuse(`Use /names inside a channel, or name one channel. ${usage("names")}`);
        }
        this.host.asking(server.id, "names", channel);
        session.send("NAMES", [channel]);
        return;
      }

      case "whois": {
        if (!session) return refuse(notConnectedText(server));
        if (!args[0]) return refuse(usage("whois"));
        session.send("WHOIS", [args[0]]);
        return;
      }

      case "ctcp":
      case "ping": {
        if (!session || !server) return refuse(notConnectedText(server));
        const nick = args[0];
        const command = cmd === "ping" ? "PING" : args[1]?.toUpperCase();
        if (!nick || !command) return refuse(usage(cmd));
        // Not "#rust", "@#rust" (its ops) or "bob,alice": a reply from each would show as one nobody asked for.
        if (nick.includes(",") || isChannel(nick) || statusTarget(nick, session.isupport.statusmsg, chantypes)) {
          return refuse(`/${cmd} asks one person, not a channel. ${usage(cmd)}`);
        }
        if (nick.startsWith(":")) return refuse(colonTargetText(nick));
        if (command === "ACTION") return refuse("Use /me to send an action.");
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
        if (!session || !server) return refuse(notConnectedText(server));
        if (!session.caps.has(ACCOUNT_REGISTRATION_CAP)) {
          return refuse(`${server.name} does not let honk create an account. Its NickServ may: /msg NickServ HELP REGISTER`);
        }
        if (cmd === "verify") {
          if (args.length !== 2) return refuse(usage("verify"));
          session.send("VERIFY", args);
          return;
        }
        if (!session.passwordSafe) {
          return refuse(`The connection to ${server.name} has no TLS, so honk will not send a password on it. Connect with TLS first.`);
        }
        const params = registerParams(rest, session.caps.offered.get(ACCOUNT_REGISTRATION_CAP) ?? "");
        if (typeof params === "string") return refuse(params);
        // Only a line that went out gets an answer that may use its password.
        if (session.send("REGISTER", params)) this.host.registering(server.id, params[2]!);
        return;
      }

      case "delay":
        // The manager runs it between onConnect lines (#363). It is not in the table of
        // commands, so the command hint never offers it while you type.
        return refuse(`/delay works only in a server's "onConnect" list in the config file, such as "/delay 2".`);

      case "raw": {
        if (!session) return refuse(notConnectedText(server));
        if (!rest) return refuse(usage("raw"));
        // The line as typed: "/raw PRIVMSG #a :hi there" goes out as it is. A line it
        // can't send is said by Commands.run.
        session.sendRaw(rest);
        if (server) this.askingRaw(server, session, rest);
        return;
      }

      case "history": {
        if (!session || !server) return refuse(notConnectedText(server));
        if (!session.caps.has("draft/chathistory")) {
          return refuse("This server does not keep history, so /history can't load older messages.");
        }
        if (activeBuffer === STATUS_BUFFER) {
          return refuse(insideOnly("history"));
        }
        if (!viaServer(bufferKindFor(activeBuffer, chantypes))) {
          return refuse("A DCC chat goes straight between two people: no server keeps its history.");
        }
        const wanted = Math.min(200, Math.max(1, Number(args[0]) || 50));
        const buf = findBuffer(server, activeBuffer);
        // Older lines past the cap would be fetched and then trimmed right away.
        // When the request must shrink, the notice below takes one line of the room too.
        const room = MAX_MESSAGES_WITH_HISTORY - (buf?.messages.length ?? 0);
        const limit = wanted <= room ? wanted : room - 1;
        if (limit <= 0) {
          return refuse(`Scrollback is full (${MAX_MESSAGES_WITH_HISTORY} lines). Use /clear to start over.`);
        }
        if (limit < wanted) {
          reply(
            `Fetching only ${limit} lines: scrollback holds at most ${MAX_MESSAGES_WITH_HISTORY}.`,
          );
        }
        this.host.askOlder(server.id, session, activeBuffer, buf?.messages ?? [], limit);
        return;
      }

      case "clear": {
        // On the welcome screen: the Lines under its frame.
        if (!server) return this.host.clearNotices();
        const buf = findBuffer(server, activeBuffer);
        if (!buf) return;
        putBuffer(server, activeBuffer, { ...buf, messages: [], messageLimit: undefined, scrollbackFull: undefined });
        this.host.cleared(server.id, activeBuffer);
        this.host.emit();
        return;
      }

      case "echo": {
        // Your own text, shown here and sent nowhere: "/echo deploy at 5" -> "deploy at 5".
        // As typed after "/echo ", with its spaces: "/echo    (o.o)" keeps the indent.
        if (!rest) return refuse(usage("echo"));
        return reply(line.slice(spaceIdx + 1));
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
        return refuse(`/${cmd} is not a command. Type /help to list the commands.`);
    }
  }
}

/**
 * The last line of /help: "Press Ctrl+O for the omnibox, then ? to see what it does.
 * Ctrl+F searches your chat logs.", naming the keys in use.
 */
function helpFooter(): string {
  const omnibox = keyName("omnibox");
  const press = omnibox ? `Press ${omnibox} for the omnibox, then ? to see what it does. ` : "";
  return `${press}${keyOr("search")} searches your chat logs.`;
}

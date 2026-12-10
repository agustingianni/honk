/**
 * The chat lines people send: PRIVMSG, actions (/me) and NOTICE, as they arrive live.
 * Each one becomes a Line in its Buffer and a row in the Log. History comes whole at
 * the end of its batch instead (History.batchEnd in history.ts).
 *
 * Chat gets what it needs from the manager through ChatHost. Example:
 *
 *   :alice!a@h PRIVMSG #rust :goose: hi     -> #rust: "goose: hi" from alice, a Mention
 *   :alice!a@h PRIVMSG goose :hi            -> the DM "alice"
 *   :alice!a@h PRIVMSG goose :\x01VERSION\x01  -> not shown (ctcpReplies.ts answers it)
 *   :alice!a@h PRIVMSG @#rust :kick him     -> #rust: "[@] kick him", sent to its ops only
 */

import { relayedWithPrefix } from "./bridges.ts";
import { bufferKey, makeMessage } from "./buffers.ts";
import type { SentPart } from "./echo.ts";
import type { LineTags } from "./ircLine.ts";
import type { ChatInput } from "./logRecorder.ts";
import {
  casemappingOf,
  chantypesOf,
  isChannelName,
  isUserSender,
  mentionsHighlight,
  mentionsNick,
  routeLine,
  sameNick,
  statusLine,
  STATUS_BUFFER,
  UNKNOWN_SENDER,
} from "./names.ts";
import type { Ctcp, Known } from "./protocol/index.ts";
import type { ChatMessage, ServerState } from "../types.ts";

/** A PRIVMSG or NOTICE, as the protocol layer reads it. */
export type ChatView = Extract<Known, { type: "privmsg" | "notice" }>;

/** What Chat needs from the manager. */
export interface ChatHost {
  server(serverId: string): ServerState | undefined;
  /** Shows a Line in a Buffer, and opens the Buffer if it has to. */
  show(serverId: string, buffer: string, message: ChatMessage): void;
  /** Writes a chat row to the Log, when honk keeps one. */
  log(serverId: string, buffer: string, input: ChatInput): void;
  renameBuffer(serverId: string, from: string, to: string): void;
  /** Someone wrote, so they are back: their next "is away" shows again. */
  spoke(serverId: string, nick: string): void;
  /**
   * If this is the echo of a line you sent to `target` from here, the Outbox updates
   * that line and returns true. See outbox.ts and echo.ts.
   */
  takeEcho(serverId: string, target: string, part: SentPart, tags: LineTags): boolean;
  /** The server's STATUSMSG characters, such as "@+". See statusLine. */
  statusmsg(serverId: string): string;
  /** True if `nick` is a bot (#378): its Lines get the mark. See UserLists.markBot. */
  isBot(serverId: string, nick: string): boolean;
  /**
   * True if a line from someone else in `buffer` is a Mention: it names your nick, a
   * Highlight word, or the nick honk waits to take back after a drop (IrcManager.namesYou).
   */
  namesYou(serverId: string, buffer: string, text: string): boolean;
  /**
   * `message`, from `source` in `target`, as a Relayed line when a Bridge bot sent it
   * (#769); else `message` itself. See bridges.ts.
   */
  relay(serverId: string, source: string | undefined, target: string, message: ChatMessage): ChatMessage;
  /** True if the server has Bridge bots, so a line may be relayed. */
  hasBridges(serverId: string): boolean;
}

export class Chat {
  constructor(private readonly host: ChatHost) {}

  /**
   * `{ bot: true }` for a line from someone else that is a bot's: it has the `bot` tag,
   * even when old, or its nick is a bot now (#378). Otherwise `{}`.
   */
  private botFlag(serverId: string, nick: string, tags: LineTags, self: boolean): { bot?: true } {
    return !self && (tags.bot || this.host.isBot(serverId, nick)) ? { bot: true } : {};
  }

  /**
   * Someone else wrote `text` in `target`: a DM opened as "/msg dave" takes the sender's
   * real casing ("Dave"), the sender is back, so their next "is away" shows again, even
   * with the same text. True if the line is a Mention.
   */
  private otherWrote(serverId: string, from: string, target: string, text: string): boolean {
    const server = this.host.server(serverId);
    if (!isChannelName(target, chantypesOf(server))) this.host.renameBuffer(serverId, target, target);
    this.host.spoke(serverId, from);
    return this.host.namesYou(serverId, target, text);
  }

  /**
   * A PRIVMSG from `source` ("nick!user@host"). /me is CTCP ACTION; other CTCP queries
   * are not shown.
   */
  privmsg(serverId: string, v: ChatView, tags: LineTags, source?: string): void {
    if (!isShown("privmsg", v.ctcp)) return;
    const kind = v.ctcp ? "action" : "message";
    this.line(serverId, kind, v.from, v.target, v.ctcp ? v.ctcp.text : v.text, tags, source);
  }

  /**
   * A NOTICE. One to a channel shows there. One to you from a user or service shows
   * in the DM with the sender when that DM is open, and in *status otherwise; the Log
   * keeps it in that DM either way (#599). A CTCP reply is not shown here (ctcpQueries.ts). The echo of your
   * own /notice is not shown again: the line /notice showed takes it.
   */
  notice(serverId: string, v: ChatView, tags: LineTags): void {
    if (!isShown("notice", v.ctcp)) return;
    const server = this.host.server(serverId);
    const from = v.from || "server";
    const self = sameNick(from, server?.nick, casemappingOf(server));
    const chantypes = chantypesOf(server);
    const { target: to, text } = statusLine(v.target, v.text, self, this.host.statusmsg(serverId), chantypes);
    // The echo of a /notice you sent here takes over the line already shown (echo.ts).
    if (self && this.host.takeEcho(serverId, to, { kind: "notice", text }, tags)) return;
    const logTarget = noticeLogTarget(server, to, from, self);
    const inDm = showsInSenderDm(server, logTarget, from);
    const target = inDm ? from : isChannelName(to, chantypes) ? to : STATUS_BUFFER;
    // In the DM, a notice counts as a line someone wrote there, as a message does. In a
    // channel, one that names you is a Mention, as a message is (#707).
    const isMention = inDm
      ? this.otherWrote(serverId, from, from, text)
      : !self && isChannelName(to, chantypes) && this.host.namesYou(serverId, to, text);
    this.host.show(
      serverId,
      target,
      makeMessage("notice", text, {
        from,
        tags,
        isHistory: false,
        isMention,
        toYou: inDm,
        ...this.botFlag(serverId, from, tags, self),
      }),
    );
    // After the screen: a Buffer the notice opens loads the Log, which must not have it yet.
    if (logTarget) this.host.log(serverId, logTarget, { kind: "notice", from, text, tags, self });
  }

  /**
   * A chat line. With echo-message the server sends our own lines back (typed here, or
   * sent from another client on the same bouncer account); the echo of a line this
   * client already showed takes over that line. See echo.ts. A line from a Bridge bot
   * shows as a Relayed line, and is a Mention only when its relayed text names you.
   */
  private line(
    serverId: string,
    kind: SentPart["kind"],
    nick: string,
    rawTarget: string,
    text: string,
    tags: LineTags,
    source = nick,
  ): void {
    const server = this.host.server(serverId);
    if (!server) return;
    const from = nick || UNKNOWN_SENDER;
    const isSelf = sameNick(from, server.nick, casemappingOf(server));
    const chantypes = server.chantypes;
    const { target, text: shown } = routeLine(rawTarget, text, from, isSelf, this.host.statusmsg(serverId), chantypes);
    const toYou = !isSelf && !isChannelName(target, chantypes);

    // The echo of a line you sent here takes over the line already shown, so it
    // shows once, with the server's text and msgid. Only the first part of a split
    // line does; the other parts are new lines, as everyone else sees them.
    if (isSelf && this.host.takeEcho(serverId, target, { kind, text }, tags)) return;

    const raw = makeMessage(kind, shown, {
      from,
      tags,
      toYou,
      isSelf,
      isHistory: false,
      ...this.botFlag(serverId, from, tags, isSelf),
    });
    const relays = !isSelf && this.host.hasBridges(serverId);
    const message = relays ? relayedWithPrefix(raw, text, (m) => this.host.relay(serverId, source, target, m)) : raw;
    const isMention = !isSelf && this.otherWrote(serverId, from, target, message.relay ? message.text : text);
    this.host.show(serverId, target, { ...message, isMention });
    this.host.log(serverId, target, { kind, from, text: shown, tags, self: isSelf });
  }
}

/**
 * Whether a PRIVMSG or NOTICE shows as a Line, live or from History. Of CTCP, only a
 * PRIVMSG ACTION (/me) shows, with or without its closing \x01 (#172). A CTCP query
 * is answered quietly or not at all (ctcpReplies.ts), and a CTCP NOTICE is the reply
 * to one, which ctcpQueries.ts shows live as "bob: VERSION ...", and History never.
 * A NOTICE ACTION shows nowhere.
 *
 *   privmsg "\x01ACTION waves\x01" -> true
 *   privmsg "\x01VERSION\x01"      -> false
 *   notice  "\x01VERSION honk\x01" -> false
 */
export function isShown(type: "privmsg" | "notice", ctcp: Ctcp | undefined): boolean {
  return !ctcp || (type === "privmsg" && ctcp.command === "ACTION");
}

/**
 * True if `message` is a Line for you: a Mention, or a line someone sent to you (a DM).
 * It notifies, and marks its Buffer's badge. IrcManager.isForYou asks the same of an
 * unread line from History, which has no flags yet: it reads the text and the Buffer.
 */
export function isLineForYou(message: ChatMessage): boolean {
  return message.isMention === true || message.toYou === true;
}

/**
 * True if a line with `text` is a Mention: it names your nick or one of your
 * `highlights` as a whole word (#362), in a channel or in a DM. A DM line that does not
 * is no Mention, though it is a Line for you (ChatMessage.toYou). Your own lines never
 * are; the callers check that.
 *
 *   highlights ["deploy failed"]: "Deploy failed on web1" -> true
 *   highlights ["honk"]:          "honking geese"         -> false
 *   in a DM:                      "are you around?"       -> false
 */
export function isMentionIn(server: ServerState | undefined, text: string, highlights: readonly string[]): boolean {
  const nick = server?.nick;
  return (nick !== undefined && mentionsNick(text, nick, casemappingOf(server))) || mentionsHighlight(text, highlights);
}

/**
 * True when the notice goes in the DM with its sender (as the Log files it), and that
 * DM is open. A Buffer of another kind with the sender's name, such as *status for
 * ZNC's "*status" module, is not that DM.
 */
function showsInSenderDm(server: ServerState | undefined, logTarget: string | undefined, from: string): boolean {
  return logTarget === from && server !== undefined && server.buffers[bufferKey(server, from)]?.kind === "dm";
}

/**
 * Where the Log files a notice: its channel, or the DM with the other person. A
 * notice to you goes in the DM with the sender, even when the screen shows it in
 * *status. A notice from the server itself ("irc.libera.chat") stays out.
 */
function noticeLogTarget(server: ServerState | undefined, target: string, from: string, self: boolean): string | undefined {
  if (isChannelName(target, chantypesOf(server)) || self) return target;
  const toYou = sameNick(target, server?.nick, casemappingOf(server));
  return toYou && isUserSender(from) ? from : undefined;
}

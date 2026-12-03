/**
 * A typed view of the commands honk handles. A command with no view stays a plain
 * Message. The manager switches on `type`, so a new member here that it forgets is a
 * compile error there.
 *
 *   view(parseMessage(":alice!a@h PRIVMSG #honk :\x01ACTION waves\x01"))
 *   -> { type: "privmsg", from: "alice", target: "#honk", text: "\x01ACTION waves\x01",
 *        ctcp: { command: "ACTION", text: "waves" } }
 */

import { nickOf, parseTimestampParam, type Message } from "./message.ts";

export interface Ctcp {
  /** Uppercase: "ACTION", "VERSION". */
  readonly command: string;
  readonly text: string;
}

export type Known =
  | {
      readonly type: "privmsg" | "notice";
      readonly from: string;
      readonly target: string;
      /** The whole text, with the \x01 of a CTCP. */
      readonly text: string;
      readonly ctcp?: Ctcp;
    }
  | { readonly type: "join"; readonly nick: string; readonly channel: string; readonly account?: string }
  | { readonly type: "part"; readonly nick: string; readonly channel: string; readonly reason: string }
  | {
      readonly type: "kick";
      readonly by: string;
      readonly channel: string;
      readonly nick: string;
      readonly reason: string;
    }
  | { readonly type: "quit"; readonly nick: string; readonly reason: string }
  | { readonly type: "nick"; readonly from: string; readonly to: string }
  /** `by` renamed channel `from` to `to` (IRCv3 draft/channel-rename). `by` may be a server name. */
  | { readonly type: "rename"; readonly by: string; readonly from: string; readonly to: string; readonly reason: string }
  | { readonly type: "topic"; readonly nick: string; readonly channel: string; readonly text: string }
  /** `nick` set `modes` on `target`, a channel or a nick. A server sets modes too. */
  | { readonly type: "mode"; readonly nick: string; readonly target: string; readonly modes: readonly string[] }
  | { readonly type: "chghost"; readonly nick: string; readonly user: string; readonly host: string }
  /** away-notify: `nick` is away with `text`, or back when there is no text. */
  | { readonly type: "away"; readonly nick: string; readonly text: string }
  /**
   * draft/read-marker: how far you have read `target`, in ms. Undefined for "*", which
   * means never read.
   */
  | { readonly type: "markread"; readonly target: string; readonly time: number | undefined }
  /**
   * A TAGMSG: client-only tags with no text (IRCv3 message-tags), such as `+typing`.
   * The tags are on the Message.
   */
  | { readonly type: "tagmsg"; readonly from: string; readonly target: string }
  | { readonly type: "error"; readonly text: string }
  /** `from`, an IRC operator or a server, wrote `text` to every user with +w. */
  | { readonly type: "wallops"; readonly from: string; readonly text: string }
  /** `by`, an IRC operator or a server, cut `nick` off the network. */
  | { readonly type: "kill"; readonly by: string; readonly nick: string; readonly reason: string }
  | {
      readonly type: "standard-reply";
      readonly level: "FAIL" | "WARN" | "NOTE";
      readonly command: string;
      readonly code: string;
      readonly context: readonly string[];
      readonly text: string;
    }
  | { readonly type: "numeric"; readonly code: string; readonly me: string; readonly args: readonly string[] };

/** The view of one command, or of several: ViewOf<"join"> for a JOIN. */
export type ViewOf<T extends Known["type"]> = Extract<Known, { type: T }>;

const param = (m: Message, i: number): string => m.params[i] ?? "";

/**
 * CTCP: "\x01ACTION waves\x01" -> { command: "ACTION", text: "waves" }. The closing \x01
 * is optional, since some clients leave it out (#172).
 */
export function parseCtcp(text: string): Ctcp | undefined {
  if (!text.startsWith("\x01")) return undefined;
  const body = text.slice(1, text.endsWith("\x01") && text.length > 1 ? -1 : undefined);
  const sp = body.indexOf(" ");
  if (sp === -1) return { command: body.toUpperCase(), text: "" };
  return { command: body.slice(0, sp).toUpperCase(), text: body.slice(sp + 1) };
}

/** The typed view of a message, or undefined for a command honk does not handle. */
export function view(m: Message): Known | undefined {
  const nick = nickOf(m);
  switch (m.command) {
    case "PRIVMSG":
    case "NOTICE":
      return textView(m.command === "PRIVMSG" ? "privmsg" : "notice", nick, param(m, 0), param(m, 1));
    case "JOIN": {
      // extended-join: "JOIN #chan account :realname", with "*" for no account.
      const account = m.params[1];
      return { type: "join", nick, channel: param(m, 0), ...(account && account !== "*" ? { account } : {}) };
    }
    case "PART":
      return { type: "part", nick, channel: param(m, 0), reason: param(m, 1) };
    case "KICK":
      return { type: "kick", by: nick, channel: param(m, 0), nick: param(m, 1), reason: param(m, 2) };
    case "QUIT":
      return { type: "quit", nick, reason: param(m, 0) };
    case "NICK":
      return { type: "nick", from: nick, to: param(m, 0) };
    case "RENAME":
      // With no source, the server did it: "the server renamed #a to #b".
      return { type: "rename", by: nick || "the server", from: param(m, 0), to: param(m, 1), reason: param(m, 2) };
    case "TOPIC":
      return { type: "topic", nick, channel: param(m, 0), text: param(m, 1) };
    case "MODE":
      return { type: "mode", nick, target: param(m, 0), modes: m.params.slice(1) };
    case "CHGHOST":
      return { type: "chghost", nick, user: param(m, 0), host: param(m, 1) };
    case "AWAY":
      return { type: "away", nick, text: param(m, 0) };
    case "MARKREAD":
      // "MARKREAD #honk timestamp=2026-11-26T22:14:03.120Z", or "*" for never read.
      return { type: "markread", target: param(m, 0), time: parseTimestampParam(m.params[1]) };
    case "TAGMSG":
      return { type: "tagmsg", from: nick, target: param(m, 0) };
    case "ERROR":
      return { type: "error", text: param(m, 0) };
    case "WALLOPS":
      return { type: "wallops", from: nick, text: param(m, 0) };
    case "KILL":
      return { type: "kill", by: nick, nick: param(m, 0), reason: param(m, 1) };
    case "FAIL":
    case "WARN":
    case "NOTE":
      return {
        type: "standard-reply",
        level: m.command,
        command: param(m, 0),
        code: param(m, 1),
        context: m.params.slice(2, -1),
        text: m.params.at(-1) ?? "",
      };
    default:
      if (/^\d{3}$/.test(m.command)) {
        return { type: "numeric", code: m.command, me: param(m, 0), args: m.params.slice(1) };
      }
      return undefined;
  }
}

/** A privmsg or notice view, with its CTCP when the text is one. */
export function textView(type: "privmsg" | "notice", from: string, target: string, text: string): Known {
  const ctcp = parseCtcp(text);
  return { type, from, target, text, ...(ctcp ? { ctcp } : {}) };
}

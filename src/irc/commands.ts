import { altKey } from "../altKey.ts";
import { isChannelName } from "./names.ts";
import { byteLength } from "./protocol/splitter.ts";

/** The slash commands that Commands.run runs (slashCommands.ts), for completion, /help and the omnibox. */
export interface SlashCommand {
  name: string;
  /** Argument syntax. An argument in <angle brackets> is required. */
  args?: string;
  summary: string;
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { name: "join", args: "<#channel>[,#more] [key]", summary: "Join channels" },
  {
    name: "close",
    args: "[#channel|nick]",
    // A getter: the key's name is "Option+W" on macOS, known only after applyPlatform.
    get summary() {
      return `Close a channel or DM (also ${altKey("W")}); in *status, close the server, and forget one you added`;
    },
  },
  { name: "part", args: "[#channel] [reason]", summary: "Leave a channel with a reason, or close this DM" },
  { name: "pin", summary: "Pin this channel or DM to the top of the sidebar" },
  { name: "unpin", summary: "Put this pinned channel or DM back in its server's group" },
  { name: "msg", args: "<nick|#channel> [text]", summary: "Open a DM, and send text if given" },
  { name: "query", args: "<nick|#channel> [text]", summary: "Same as /msg" },
  { name: "me", args: "<action>", summary: "Send an action" },
  { name: "notice", args: "<nick|#channel> <text>", summary: "Send a notice" },
  { name: "nick", args: "<newnick>", summary: "Change your nick" },
  { name: "away", args: "[text]", summary: "Set yourself away with a text, or come back with none" },
  { name: "topic", args: "[text | -delete [#channel]]", summary: "Show or set this channel's topic; -delete clears it" },
  { name: "mode", args: "[#channel|nick] [modes]", summary: "Show or change this channel's modes, or your own with your nick" },
  { name: "kick", args: "<nick> [reason]", summary: "Remove someone from this channel" },
  { name: "op", args: "<nick>...", summary: "Make people operators of this channel" },
  { name: "deop", args: "<nick>...", summary: "Take operator status away" },
  { name: "voice", args: "<nick>...", summary: "Let people talk in this moderated channel" },
  { name: "devoice", args: "<nick>...", summary: "Take voice away" },
  { name: "ban", args: "<nick|mask>...", summary: "Ban from this channel: *!*@host when honk knows the host, else nick!*@*" },
  { name: "unban", args: "<nick|mask>...", summary: "Remove a ban from this channel" },
  { name: "kickban", args: "<nick> [reason]", summary: "Ban someone as /ban does, then kick them" },
  { name: "cycle", args: "[reason]", summary: "Leave this channel and join it again, keeping its buffer" },
  { name: "invite", args: "<nick> [#channel]", summary: "Invite someone to this channel, or to the one you name" },
  { name: "whois", args: "<nick>", summary: "Look up a user" },
  { name: "ctcp", args: "<nick> <COMMAND> [args]", summary: "Send a CTCP query, such as VERSION; the reply shows here" },
  { name: "ping", args: "<nick>", summary: "Measure the round trip to someone with a CTCP PING" },
  { name: "motd", summary: "Show the server's message of the day" },
  { name: "history", args: "[count]", summary: "Load older messages" },
  {
    name: "connect",
    args: "[-notls] [-fingerprint <sha256>] <host|ircs://url> [port] [nick] [#channel...]",
    summary: "Connect to a server. The word after the port is the nick, not a password. No host: reconnect this one",
  },
  { name: "disconnect", args: "[reason]", summary: "Disconnect from this server" },
  { name: "save", summary: "Save this server to your config file, to connect at every start" },
  {
    name: "trust",
    args: "<sha256-fingerprint>",
    summary: "Trust this server's own certificate by its fingerprint, until honk quits",
  },
  { name: "raw", args: "<COMMAND ...>", summary: "Send a raw IRC line" },
  { name: "clear", summary: "Clear this buffer" },
  { name: "search", args: "[words]", summary: "Search your chat logs (also Ctrl+F)" },
  {
    name: "list",
    args: "[words]",
    get summary() {
      return `List and search this server's channels (also ${altKey("L")})`;
    },
  },
  { name: "demo", summary: "Open the offline demo" },
  { name: "help", summary: "List the commands" },
  { name: "quit", summary: "Quit the app" },
];

/** True if the command can't run without arguments ("/whois" alone only prints its usage). */
export function needsArgs(cmd: SlashCommand): boolean {
  return cmd.args?.startsWith("<") ?? false;
}

/** How to type it, as /help and the omnibox show it: "/whois <nick>", "/clear". */
export function syntax(cmd: SlashCommand): string {
  return cmd.args ? `/${cmd.name} ${cmd.args}` : `/${cmd.name}`;
}

/**
 * The words after `/name`, "" for `/name` alone, or undefined when `line` is another
 * command: commandWords("search", "/search borrow checker") -> "borrow checker".
 */
function commandWords(name: string, line: string): string | undefined {
  const m = new RegExp(`^/${name}(?:\\s+(.*))?$`, "i").exec(line.trim());
  return m ? (m[1] ?? "") : undefined;
}

/** The words after "/search", or undefined if `line` is not a /search command. */
export const searchCommand = (line: string): string | undefined => commandWords("search", line);

/** The words after "/list", or undefined if `line` is not a /list command. */
export const listCommand = (line: string): string | undefined => commandWords("list", line);

export function findSlashCommand(name: string): SlashCommand | undefined {
  const lower = name.toLowerCase();
  return SLASH_COMMANDS.find((c) => c.name === lower);
}

/** "Usage: /whois <nick>", from the command table, so it matches /help and the omnibox. */
export function usage(name: string): string {
  const cmd = findSlashCommand(name);
  return `Usage: ${cmd ? syntax(cmd) : `/${name}`}`;
}

/**
 * Why text typed in a channel you were kicked from is not sent. The input's
 * placeholder ends with "..." instead.
 */
export function kickedText(channel: string, end = "."): string {
  return `You are not in ${channel}. Type /join to rejoin${end}`;
}

/**
 * What a channel from a link says until you join it (see BufferState.joinOnEnter). The
 * input's placeholder leaves out the network and ends with "..." instead.
 */
export function joinOnEnterText(channel: string, network?: string, end = "."): string {
  return `Press Enter to join ${channel}${network ? ` on ${network}` : ""}${end}`;
}

/** The error for a command that needs a channel or DM, used from *status. */
export function insideOnly(name: string): string {
  return `Use /${name} inside a channel or DM.`;
}

/** The error for a command that works on the channel you are in, typed elsewhere. */
export function channelOnly(name: string): string {
  return `Use /${name} inside a channel.`;
}

/** True for a ban mask such as "*!*@spam.net", false for a nick. */
export function isMask(word: string): boolean {
  return word.includes("!") || word.includes("@");
}

/**
 * The masks that /unban removes for `word`: both that /ban may have set for a nick,
 * since honk may have learned its host only after the ban.
 *
 *   unbanMasks("bob", "example.org") -> ["*!*@example.org", "bob!*@*"]
 */
export function unbanMasks(word: string, host: string | undefined): string[] {
  const mask = banMask(word, host);
  const byNick = banMask(word, undefined);
  return mask === byNick ? [mask] : [mask, byNick];
}

/**
 * The mask that /ban and /unban use for `word`. A word with "!" or "@" is a mask already
 * and stays as typed. A nick becomes *!*@host when honk knows its host, else nick!*@*:
 *
 *   banMask("bob", "example.org") -> "*!*@example.org"
 *   banMask("bob", undefined)     -> "bob!*@*"
 *   banMask("*!*@spam.net", ...)  -> "*!*@spam.net"
 */
export function banMask(word: string, host: string | undefined): string {
  if (isMask(word)) return word;
  return host ? `*!*@${host}` : `${word}!*@*`;
}

/**
 * The MODE params that give `change`, such as "+o", to each of `args`: at most `limit`
 * (ISUPPORT MODES) in one line, and at most `room` bytes for "+ooo a b c" (see
 * Session.room), so that a long list of masks never makes a line the server would refuse:
 *
 *   modeLines("+o", ["a", "b", "c", "d"], 3, 400) -> [["+ooo", "a", "b", "c"], ["+o", "d"]]
 */
export function modeLines(change: string, args: readonly string[], limit: number, room: number): string[][] {
  const [sign = "+", letter = ""] = change;
  const lines: string[][] = [];
  let some: string[] = [];
  // The bytes of "+" and of one letter and " arg" for each arg.
  let size = 1;
  const flush = () => {
    if (some.length > 0) lines.push([sign + letter.repeat(some.length), ...some]);
    some = [];
    size = 1;
  };
  for (const arg of args) {
    const more = 2 + byteLength(arg);
    if (some.length === limit || size + more > room) flush();
    some.push(arg);
    size += more;
  }
  flush();
  return lines;
}

/**
 * The channel that "/topic -delete [#channel]" clears: "" for the one you are in, or
 * undefined when `args` is a topic to set. topicToDelete(["-delete", "#go"]) -> "#go",
 * and topicToDelete(["-delete", "me"]) -> undefined, so "-delete me" is the new topic.
 */
export function topicToDelete(args: readonly string[]): string | undefined {
  if (args[0]?.toLowerCase() !== "-delete" || args.length > 2) return undefined;
  const channel = args[1] ?? "";
  return channel === "" || isChannelName(channel) ? channel : undefined;
}

import { type Action, keyName } from "../keys.ts";
import { isConnectChannel, isPortWord } from "../connectTarget.ts";
import { ANY_CHANTYPES, isChannelName, isOneChannel } from "./names.ts";
import { hidePasswords, redact } from "./protocol/redact.ts";
import { byteLength } from "./protocol/splitter.ts";
import type { BufferState } from "../types.ts";

/** One argument of a slash command. */
export interface CommandArg {
  /** As the syntax shows it: "<nick>" is required, "[reason]" is not. */
  syntax: string;
  /**
   * It takes the rest of the line: free text such as "[reason]", or a list such as
   * "<nick>...". Always the last argument.
   */
  rest?: boolean;
  /**
   * For an optional argument the command tells apart by its look: whether `word` is it.
   * A word that is not goes to the next argument: "/part bye" has no channel.
   */
  fits?: (word: string) => boolean;
}

/** An option of a slash command, such as /connect's "-notls". It may come anywhere. */
export interface CommandFlag {
  name: string;
  /** The word after it, as the syntax shows it: "<sha256>". None for a flag alone. */
  value?: string;
}

/** The slash commands that Commands.run runs (slashCommands.ts), for completion, /help and the omnibox. */
export interface SlashCommand {
  name: string;
  /** Other names that run it: /j for /join. */
  aliases?: readonly string[];
  flags?: readonly CommandFlag[];
  args?: readonly CommandArg[];
  /** What it does, short: the command hint shows it after the arguments. */
  summary: string;
  /** More about it, for /help. */
  more?: string;
  /** The action whose key does the same: /help says "Also Alt+W" while it has a key. */
  key?: Action;
  /** A short line to type, shown by the command hint before any argument and by /help. */
  example?: string;
  /**
   * Picked in the omnibox, it fills the query instead of running, though it runs without
   * arguments: alone it does something you should see on the line first (/trust).
   */
  typedOnly?: true;
}

const arg = (syntax: string): CommandArg => ({ syntax });
const rest = (syntax: string): CommandArg => ({ syntax, rest: true });
/** An optional argument the command tells apart by its look: see CommandArg.fits. */
const optional = (syntax: string, fits: (word: string) => boolean): CommandArg => ({ syntax, fits });

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  {
    name: "join",
    aliases: ["j"],
    args: [arg("<#channel>[,#more]"), arg("[key]")],
    summary: "Join channels",
    more: "/join 0 leaves every channel you are in on this server, after it asks you",
    example: "/join #rust",
  },
  {
    name: "close",
    args: [arg("[#channel|nick]")],
    summary: "Close a channel or DM",
    key: "closeBuffer",
    more: "In *status, close the server, and forget one you added",
    example: "/close #rust",
  },
  { name: "part", aliases: ["p", "leave"], args: [optional("[#channel]", (w) => isChannelName(w, ANY_CHANTYPES)) /* the hint knows no server */, rest("[reason]")], summary: "Leave a channel, or close this DM", example: "/part #rust bye" },
  { name: "pin", summary: "Pin this channel or DM to the top of the sidebar" },
  { name: "unpin", summary: "Put this pinned channel or DM back in its server's group" },
  { name: "msg", args: [arg("<nick|#channel>"), rest("[text]")], summary: "Open a DM", more: "With text, send it too", example: "/msg alice hi" },
  { name: "query", args: [arg("<nick|#channel>"), rest("[text]")], summary: "Same as /msg", example: "/query alice" },
  { name: "ns", args: [rest("<command>")], summary: "Message NickServ", more: "Same as /msg NickServ", example: "/ns info goose" },
  { name: "cs", args: [rest("<command>")], summary: "Message ChanServ", more: "Same as /msg ChanServ", example: "/cs op #honk" },
  { name: "me", args: [rest("<action>")], summary: "Send an action", example: "/me waves" },
  { name: "notice", args: [arg("<nick|#channel>"), rest("<text>")], summary: "Send a notice", example: "/notice alice hi" },
  { name: "nick", args: [arg("<newnick>")], summary: "Change your nick", example: "/nick goose_" },
  { name: "away", args: [rest("[text]")], summary: "Set yourself away", more: "With no text, come back", example: "/away lunch" },
  {
    name: "topic",
    args: [optional("[#channel]", (w) => isChannelName(w, ANY_CHANTYPES)) /* the hint knows no server */, rest("[text]")],
    summary: "Show or set a channel's topic",
    more: "This channel's, or the one you name. /topic -delete [#channel] clears it",
    example: "/topic #rust Release on Friday",
  },
  {
    name: "mode",
    // Modes start with + or -, a channel or nick does not.
    args: [optional("[#channel|nick]", (w) => !/^[+-]/.test(w)), rest("[modes]")],
    summary: "Show or change modes",
    more: "This channel's, or your own with your nick",
    example: "/mode +m",
  },
  {
    name: "umode",
    args: [rest("[+-modes]")],
    summary: "Show or change your user modes",
    more: "Add w to get wallops. With no modes, the server says which ones you have",
    example: "/umode +w",
  },
  { name: "kick", args: [arg("<nick>"), rest("[reason]")], summary: "Remove someone from this channel", example: "/kick troll spam" },
  { name: "op", args: [rest("<nick>...")], summary: "Make people operators of this channel", example: "/op alice bob" },
  { name: "deop", args: [rest("<nick>...")], summary: "Take operator status away", example: "/deop alice" },
  {
    name: "halfop",
    args: [rest("<nick>...")],
    summary: "Make people halfops of this channel",
    more: "A halfop (%) can kick and voice others, but not operators. Only on servers with halfops",
    example: "/halfop alice",
  },
  { name: "dehalfop", args: [rest("<nick>...")], summary: "Take halfop status away", example: "/dehalfop alice" },
  { name: "voice", args: [rest("<nick>...")], summary: "Let people talk in this moderated channel", example: "/voice alice" },
  { name: "devoice", args: [rest("<nick>...")], summary: "Take voice away", example: "/devoice alice" },
  {
    name: "ban",
    args: [rest("<nick|mask>...")],
    summary: "Ban from this channel",
    more: "*!*@host when honk knows the host, else nick!*@*",
    example: "/ban troll",
  },
  { name: "unban", args: [rest("<nick|mask>...")], summary: "Remove a ban from this channel", example: "/unban troll" },
  {
    name: "banlist",
    args: [arg("[b|e|I|q]")],
    summary: "Show this channel's bans",
    more: "Or with e its ban exceptions, with I its invite exceptions, and with q its quiets, where the server has them",
    example: "/banlist e",
  },
  { name: "kickban", args: [arg("<nick>"), rest("[reason]")], summary: "Ban someone as /ban does, then kick them", example: "/kickban troll spam" },
  { name: "cycle", args: [rest("[reason]")], summary: "Leave this channel and join it again", more: "Its buffer stays" },
  { name: "invite", args: [arg("<nick>"), arg("[#channel]")], summary: "Invite someone to this channel, or to the one you name", example: "/invite alice" },
  {
    name: "knock",
    args: [arg("<#channel>"), rest("[message]")],
    summary: "Ask the operators of a closed channel to invite you",
    more: "Only on a server that offers KNOCK",
    example: "/knock #secret",
  },
  { name: "whois", args: [arg("<nick>")], summary: "Look up a user", example: "/whois alice" },
  {
    name: "who",
    args: [arg("[#channel|mask]")],
    summary: "List the people in a channel, or the people a mask matches",
    more: "With no channel, the one you are in",
    example: "/who #rust",
  },
  { name: "whowas", args: [arg("<nick>")], summary: "Look up someone who has left the network", example: "/whowas alice" },
  { name: "names", args: [arg("[#channel]")], summary: "List the nicks in this channel, or in the one you name", example: "/names #rust" },
  { name: "ctcp", args: [arg("<nick>"), arg("<COMMAND>"), rest("[args]")], summary: "Send a CTCP query", more: "Such as VERSION; the reply shows here", example: "/ctcp alice VERSION" },
  { name: "ping", args: [arg("<nick>")], summary: "Measure the round trip to someone with a CTCP PING", example: "/ping alice" },
  {
    name: "dcc",
    args: [arg("[send|accept|decline|close]"), arg("[nick|number]"), rest("[file|name]")],
    summary: "Send a file over DCC, list DCC offers and transfers, or accept, decline or close one",
    more: '/dcc send bob ~/notes.txt offers a file to bob. A file you accept goes to the "downloads" folder of "dcc" in the config, and a name after the number renames it. DCC is off unless "dcc": { "enabled": true } is in the config',
    example: "/dcc send bob ~/notes.txt",
  },
  {
    name: "ignore",
    flags: [{ name: "-server" }],
    args: [arg("[nick|mask]"), rest("[types...]")],
    summary: "Hide someone's lines on this server",
    more:
      "With no nick, list who you ignore. A mask such as *!*@1.2.3.4 matches a host. The types are msgs, notices, ctcp, joins and invites; with none, all of them. The Log still keeps their lines, so /unignore loses nothing. -server also asks the server to drop them (SILENCE), until you disconnect",
    example: "/ignore spambot",
  },
  { name: "unignore", args: [arg("<nick|mask>")], summary: "Show someone's lines again", example: "/unignore spambot" },
  { name: "motd", summary: "Show the server's message of the day" },
  { name: "history", args: [arg("[count]")], summary: "Load older messages", example: "/history 200" },
  {
    name: "connect",
    aliases: ["reconnect"],
    flags: [{ name: "-notls" }, { name: "-fingerprint", value: "<sha256>" }],
    // Told apart as parseConnectArgs does: a port by its digits, a channel by # or &.
    args: [
      arg("<host|ircs://url>"),
      optional("[port]", isPortWord),
      optional("[nick]", (w) => !isConnectChannel(w)),
      { ...rest("[#channel...]"), fits: isConnectChannel },
    ],
    summary: "Connect to a server",
    more: "The word after the port is the nick, not a password. No host: reconnect this one",
    example: "/connect irc.libera.chat",
  },
  { name: "disconnect", args: [rest("[reason]")], summary: "Disconnect from this server" },
  {
    name: "register",
    args: [arg("<email|*>"), rest("<password>")],
    summary: "Create an account on this server, named after your nick",
    more: "Give * for no email. The password is never shown or written to the log",
    example: "/register goose@example.org hunter2",
  },
  {
    name: "verify",
    args: [arg("<account>"), arg("<code>")],
    summary: "Finish a /register with the code the server sent you",
    example: "/verify goose 39281",
  },
  { name: "save", summary: "Save this server and its login to your config file, to connect at every start" },
  {
    name: "reload",
    summary: "Read your config file again: connect to the servers as it says now, and apply its settings",
    more: "It names each setting it changed, and the few that change only at the next start, such as the title",
  },
  {
    name: "trust",
    args: [optional("[sha256-fingerprint]", () => true)],
    summary: "Trust this server's own certificate by its fingerprint",
    more: "With no fingerprint, the certificate honk just rejected. The reply says how long honk keeps it",
    typedOnly: true,
  },
  {
    name: "setname",
    args: [rest("<real name>")],
    summary: "Change your real name",
    more: "Only on a server with the setname capability. It lasts until honk reconnects: set realname in your config to keep it",
    example: "/setname Goose the Bird",
  },
  {
    name: "oper",
    args: [arg("<name>"), rest("<password>")],
    summary: "Log in as an IRC operator",
    more: "honk keeps this line out of the Log and the input history",
    example: "/oper goose hunter2",
  },
  { name: "raw", aliases: ["quote"], args: [rest("<COMMAND ...>")], summary: "Send a raw IRC line", example: "/raw WHO #rust" },
  { name: "clear", summary: "Clear this buffer" },
  { name: "echo", args: [rest("<text>")], summary: "Show text in this buffer", more: "Nothing is sent", example: "/echo deploy at 5" },
  {
    name: "search",
    args: [rest("[words]")],
    summary: "Search your chat logs",
    key: "search",
    example: "/search borrow checker",
  },
  {
    name: "mentions",
    summary: "List your unread mentions on every server, and the ones you read this week",
    key: "mentions",
  },
  {
    name: "settings",
    // No "more": it would follow the key, and "Ctrl+X ,. Each" reads badly.
    summary: "Change honk's settings, saved to the config file at once",
    key: "settings",
  },
  {
    name: "preview",
    args: [arg("[url]")],
    summary: "Show the image of a link",
    get more() {
      const key = keyName("preview");
      return (
        `With no link, the newest image link in this buffer${key ? `, as ${key} does` : ""}. A click on the [image] line under a link shows it too. Nothing is downloaded before you ask. Set "images": {"preview": "off"} in the config to turn previews off`
      );
    },
    example: "/preview https://example.com/cat.png",
  },
  {
    name: "list",
    args: [rest("[words]")],
    summary: "List and search this server's channels",
    key: "listChannels",
    example: "/list rust",
  },
  {
    name: "update",
    summary: "Check for a newer release of honk",
    more: "It asks GitHub now, and says how to upgrade. It downloads nothing: honk upgrade on the command line does",
  },
  { name: "demo", summary: "Open the offline demo" },
  { name: "help", args: [arg("[command]")], summary: "List the commands, or explain one", example: "/help connect" },
  { name: "quit", aliases: ["exit"], summary: "Quit the app" },
];

/** A flag as the syntax shows it: "[-notls]", "[-fingerprint <sha256>]". */
const flagSyntax = (f: CommandFlag): string => `[${f.value ? `${f.name} ${f.value}` : f.name}]`;

/** How to type it, as /help and the omnibox show it: "/whois <nick>", "/clear". */
export function syntax(cmd: SlashCommand): string {
  return [`/${cmd.name}`, ...(cmd.flags ?? []).map(flagSyntax), ...(cmd.args ?? []).map((a) => a.syntax)].join(" ");
}

/** True if the command can't run without arguments ("/whois" alone only prints its usage). */
export function needsArgs(cmd: SlashCommand): boolean {
  return !cmd.flags?.length && (cmd.args?.[0]?.syntax.startsWith("<") ?? false);
}

/** True if choosing it in the omnibox fills the query: it needs arguments, or is typedOnly. */
export function fillsQuery(cmd: SlashCommand): boolean {
  return needsArgs(cmd) || cmd.typedOnly === true;
}

/** The summary and the rest of what /help says about it, as one text. */
/**
 * The summary, the key that does the same, and the rest, for /help:
 * "Close a channel or DM. Also Alt+W. In *status, close the server, ...". The key is
 * named when /help runs, so it is "Option+W" on macOS and follows the bindings.
 */
export function description(cmd: SlashCommand): string {
  const key = cmd.key && keyName(cmd.key);
  return [cmd.summary, key && `Also ${key}`, cmd.more].filter(Boolean).join(". ");
}

/** What the command hint shows after the text of a command line. See commandHint. */
export interface CommandHint {
  /** The arguments still to type, as the syntax shows them: "[port] [nick]". May be "". */
  args: string;
  /** What the command does: its summary. */
  does: string;
  /** Only before any argument is typed. */
  example?: string;
}

/** Where the cursor is in a command line: see cursorArg. */
export type CursorSlot =
  /** Typing argument `index`, or about to; `args.length` when past the last one. */
  | { kind: "arg"; index: number }
  /** Typing a flag's name: the word starts with "-". */
  | { kind: "flag" }
  /** After a flag that takes a value; `index` is the next argument after the value. */
  | { kind: "flagValue"; flag: CommandFlag; index: number };

export interface CursorArg {
  cmd: SlashCommand;
  slot: CursorSlot;
  /** The words before the one under the cursor. */
  done: string[];
  /** The word under the cursor: "" right after a space. */
  typing: string;
}

/**
 * Which part of `cmd`'s syntax the cursor is on, at the end of `line`, the way the
 * command reads its words: flags anywhere, an optional argument skipped when a word does
 * not fit it. Undefined when `line` is not a known command followed by a space.
 *
 *   "/connect "              -> arg 0, the host
 *   "/connect irc.libera.chat 6697 #r" -> arg 3, the channels: "#r" fits no port or nick
 *   "/connect -fingerprint " -> the value of -fingerprint
 */
export function cursorArg(line: string): CursorArg | undefined {
  const m = /^\/(\S+)\s+/.exec(line);
  const cmd = m && findSlashCommand(m[1]!);
  if (!m || !cmd) return undefined;
  const flags = cmd.flags ?? [];
  const args = cmd.args ?? [];
  const done = line.slice(m[0].length).split(/\s+/);
  const typing = done.pop()!;
  const isFlag = (w: string) => flags.length > 0 && w.startsWith("-");
  // The argument `word` is, at or after `i`: past the optional ones it does not fit.
  const argFor = (word: string, i: number) => {
    while (args[i]?.fits && !args[i]!.fits!(word)) i++;
    return i;
  };

  let next = 0;
  let pendingValue: CommandFlag | undefined;
  for (const w of done) {
    if (pendingValue) pendingValue = undefined;
    else if (isFlag(w)) pendingValue = flags.find((f) => f.name === w && f.value);
    else next = argFor(w, next) + 1;
  }
  const slot: CursorSlot = pendingValue
    ? { kind: "flagValue", flag: pendingValue, index: next }
    : isFlag(typing)
      ? { kind: "flag" }
      : { kind: "arg", index: typing === "" ? next : argFor(typing, next) };
  return { cmd, slot, done, typing };
}

/**
 * What to show, dimmed, after `line` while you type a command: the arguments still to
 * type, what the command does, and an example. Undefined when `line` is not a known
 * command followed by a space, or nothing is left to say.
 *
 *   "/connect "                -> args "<host|ircs://url> [port] [nick] [#channel...]", example
 *   "/connect irc.libera.chat" -> args "[port] [nick] [#channel...]" (the host is being typed)
 *   "/connect -no"             -> args "[-notls]"
 *   "/msg alice hi"            -> undefined: the text takes the rest of the line
 *
 * Flags show only while you type one. An argument that takes the rest of the line ends
 * the hint once you start it.
 */
export function commandHint(line: string): CommandHint | undefined {
  const at = cursorArg(line);
  if (!at) return undefined;
  const { cmd, slot, done, typing } = at;
  const args = cmd.args ?? [];
  const after = (i: number) => (args.slice(0, i).some((a) => a.rest) ? [] : args.slice(i).map((a) => a.syntax));

  const shown =
    slot.kind === "flag"
      ? (cmd.flags ?? []).filter((f) => f.name.startsWith(typing) && !done.includes(f.name)).map(flagSyntax)
      : slot.kind === "flagValue"
        ? [...(typing === "" ? [slot.flag.value!] : []), ...after(slot.index)]
        : // The argument being typed is not shown again, only the ones after it.
          after(slot.index + (typing === "" ? 0 : 1));

  const fresh = done.length === 0 && typing === "";
  if (shown.length === 0 && !fresh) return undefined;
  return { args: shown.join(" "), does: cmd.summary, ...(fresh && cmd.example ? { example: cmd.example } : {}) };
}

/**
 * The words after `/name`, "" for `/name` alone, or undefined when `line` is another
 * command: commandWords("search", "/search borrow checker") -> "borrow checker".
 */
function commandWords(name: string, line: string): string | undefined {
  const m = new RegExp(`^/${name}(?:\\s+(.*))?$`, "i").exec(line.trim());
  return m ? (m[1] ?? "") : undefined;
}

/** The services nick that /ns and /cs message, by command name. */
export const SERVICE_COMMANDS: Readonly<Record<string, string>> = { ns: "NickServ", cs: "ChanServ" };

/**
 * True for a typed line that holds a password, which the input history must not keep:
 * /oper, /register and /verify (its code), a line that /raw sends and the trace would
 * hide (OPER, PASS, NickServ IDENTIFY, REGISTER, VERIFY: see redact), and a /msg, /ns or /cs that the Log would hide (see hidePasswords).
 *
 *   holdsPassword("/oper goose hunter2")                -> true
 *   holdsPassword("/msg NickServ IDENTIFY goose pw")    -> true
 *   holdsPassword("/msg alice identify yourself")       -> false
 */
export function holdsPassword(line: string): boolean {
  const m = /^\/(\S+)\s+(\S.*)$/.exec(line.trim());
  if (!m) return false;
  const rest = m[2]!;
  const name = findSlashCommand(m[1]!)?.name;
  switch (name) {
    case "oper":
    case "register":
    case "verify":
      return true;
    case "raw":
      return redact(rest, "", undefined) !== rest;
    case "msg":
    case "query": {
      const [, target = "", text = ""] = /^(\S+)\s*(.*)$/.exec(rest) ?? [];
      return text !== "" && hidePasswords(target, text) !== text;
    }
    case "ns":
    case "cs":
      // As the /msg it runs, so the rule for a password stays in one place.
      return holdsPassword(`/msg ${SERVICE_COMMANDS[name]} ${rest}`);
    default:
      return false;
  }
}

/** The words after "/search", or undefined if `line` is not a /search command. */
export const searchCommand = (line: string): string | undefined => commandWords("search", line);

/**
 * The link after "/preview", "" for "/preview" alone, or undefined if `line` is not a
 * /preview command: previewCommand("/preview https://a.example/cat.png") -> "https://a.example/cat.png".
 */
export const previewCommand = (line: string): string | undefined => commandWords("preview", line)?.split(/\s+/)[0];

/** True for a /settings command. */
export const isSettingsCommand = (line: string): boolean => commandWords("settings", line) !== undefined;

/** True for a /mentions command. */
export const isMentionsCommand = (line: string): boolean => commandWords("mentions", line) !== undefined;

/** True for a /reload command, which the Client runs: see reloadSettings in clientSettings.ts. */
export const isReloadCommand = (line: string): boolean => commandWords("reload", line) !== undefined;

/** The words after "/list", or undefined if `line` is not a /list command. */
export const listCommand = (line: string): string | undefined => commandWords("list", line);

export function findSlashCommand(name: string): SlashCommand | undefined {
  const lower = name.toLowerCase();
  return SLASH_COMMANDS.find((c) => c.name === lower || c.aliases?.includes(lower));
}

/** "Usage: /whois <nick>", from the command table, so it matches /help and the omnibox. */
export function usage(name: string): string {
  const cmd = findSlashCommand(name);
  return `Usage: ${cmd ? syntax(cmd) : `/${name}`}`;
}

/**
 * Why text typed in a channel you are not in is not sent, or undefined when you are in
 * it. The input's placeholder leaves out the network and ends with "..." instead:
 *
 *   kicked                  You are not in #go. Type /join to rejoin.
 *   kicked, needsKey        You are not in #go. Type /join #go <key> to join.
 *   joinOnEnter (a link)    Press Enter to join #go on Libera.
 */
export function notJoinedText(
  buf: Pick<BufferState, "name" | "kicked" | "needsKey" | "joinOnEnter">,
  network?: string,
  end = ".",
): string | undefined {
  if (buf.kicked && buf.needsKey) return `You are not in ${buf.name}. Type /join ${buf.name} <key> to join${end}`;
  if (buf.kicked) return `You are not in ${buf.name}. Type /join to rejoin${end}`;
  if (buf.joinOnEnter) return joinOnEnterText(buf.name, network, end);
  return undefined;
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

/** What /topic asks for. `channel` is "" for the channel you are in. */
export type TopicCommand =
  | { kind: "show"; channel: string }
  | { kind: "set"; channel: string; text: string }
  | { kind: "delete"; channel: string };

/**
 * Reads /topic from its words and the text after it (trimmed). A first word that is
 * one channel on this server names the channel, as in irssi. With chantypes "#&":
 *
 *   /topic #go Go 1.24   -> { kind: "set", channel: "#go", text: "Go 1.24" }
 *   /topic Go 1.24       -> { kind: "set", channel: "", text: "Go 1.24" }
 *   /topic #go           -> { kind: "show", channel: "#go" }
 *   /topic -delete #go   -> { kind: "delete", channel: "#go" }
 *   /topic -delete me    -> { kind: "set", channel: "", text: "-delete me" }
 *
 * A topic that starts with a channel name names the channel twice: "#go #go rocks".
 */
export function parseTopic(args: readonly string[], rest: string, chantypes: string): TopicCommand {
  const [first = "", second] = args;
  if (first.toLowerCase() === "-delete" && args.length <= 2 && (second === undefined || isOneChannel(second, chantypes))) {
    return { kind: "delete", channel: second ?? "" };
  }
  // "#a,#b" is a list, and TOPIC takes one channel: it stays in the text.
  const channel = isOneChannel(first, chantypes) ? first : "";
  // The text as typed, with its inner spaces.
  const text = rest.slice(channel.length).trimStart();
  return text ? { kind: "set", channel, text } : { kind: "show", channel };
}

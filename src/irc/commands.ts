import { isChannelName } from "./names.ts";

/** The slash commands that Commands.run runs (slashCommands.ts), for completion, /help and the omnibox. */
export interface SlashCommand {
  name: string;
  /** Argument syntax. An argument in <angle brackets> is required. */
  args?: string;
  summary: string;
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { name: "join", args: "<#channel>[,#more] [key]", summary: "Join channels" },
  { name: "close", args: "[#channel|nick]", summary: "Close a channel or DM (also Alt+W); in *status, close the server, and forget one you added" },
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
  { name: "whois", args: "<nick>", summary: "Look up a user" },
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
  { name: "list", args: "[words]", summary: "List and search this server's channels (also Alt+L)" },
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

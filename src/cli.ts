// What to do with the command line, decided before honk reads the config or
// takes over the terminal.

import { isIrcUrl, parseConnectArgs } from "./connectTarget.ts";

export type CliAction =
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "upgrade" }
  /** A first word that is not a command, such as a typo of "upgrade". */
  | { kind: "unknown"; word: string }
  /** Start the client with this link as the whole command line: "honk open-link <url>". */
  | { kind: "openLink"; url: string }
  /** "honk open-link" with anything but one good link: say `text` and exit 2. */
  | { kind: "badOpenLink"; text: string }
  /** Start the client. config.ts reads the flags. */
  | { kind: "run" };

export const COMMANDS = ["upgrade", "open-link"] as const;

export function cliAction(args: string[]): CliAction {
  if (args[0] === "open-link") return openLinkAction(args.slice(1));
  if (args.includes("--help") || args.includes("-h")) return { kind: "help" };
  if (args.includes("--version") || args.includes("-v")) return { kind: "version" };
  const first = args[0];
  // Every option starts with "-". A first word that does not is a command, or a server's URL.
  if (first !== undefined && !first.startsWith("-") && !isIrcUrl(first)) {
    return first === "upgrade" ? { kind: "upgrade" } : { kind: "unknown", word: first };
  }
  return { kind: "run" };
}

/**
 * The command line that the client reads, for a start: "honk open-link <url>" reads
 * like "honk <url>", so the link gets the same rules (docs/adr/0006).
 */
export function runArgs(action: CliAction, argv: string[]): string[] {
  return action.kind === "openLink" ? [action.url] : argv;
}

const OPEN_LINK_EXAMPLE = "such as honk open-link ircs://irc.libera.chat/#libera";

/**
 * "honk open-link <url>", the command a link handler runs (#356). A web page writes the
 * link, and a handler may split one that has a space, so honk reads no flags here:
 * exactly one irc:// or ircs:// link, or a refusal.
 */
function openLinkAction(rest: string[]): CliAction {
  const bad = (text: string): CliAction => ({ kind: "badOpenLink", text: `honk open-link: ${text}` });
  if (rest.length === 0) return bad(`give one irc:// or ircs:// link, ${OPEN_LINK_EXAMPLE}.`);
  if (rest.length > 1) {
    return bad(`takes one irc:// or ircs:// link and no options, but got ${rest.length} words.`);
  }
  const url = rest[0]!;
  if (!isIrcUrl(url)) return bad(`${url} is not an irc:// or ircs:// link, ${OPEN_LINK_EXAMPLE}.`);
  const target = parseConnectArgs([url]);
  if (typeof target === "string") return bad(target);
  return { kind: "openLink", url };
}

export const HELP = `honk: an IRC client for your terminal

Usage:
  honk [options]          start honk
  honk [options] url      connect to the server in an irc:// or ircs:// URL,
                          such as ircs://irc.libera.chat/#libera
  honk open-link url      the same, for a link handler: takes exactly one
                          URL and no options
  honk upgrade            install the latest release, if the install script
                          installed honk

Options:
  --server host[:port]    connect to this server (TLS unless --no-tls or port
                          6667; port 6697 by default),
                          or give an irc:// or ircs:// URL
  --port port             the server's port
  --nick nick             your nick
  --channel name          join this channel (repeat for more channels)
  --password password     log in with SASL
  --sasl                  use SASL (needs --password, or a password or saslExternal in the config)
  --no-tls                connect without TLS
  --config path           read this config file, not ~/.config/honk/config.json
  --theme name            use this color theme, such as nord
  --timestamps format     the time on chat lines: HH:mm, HH:mm:ss, "h:mm a"
                          or none
  --ascii                 draw only ASCII symbols, for fonts or terminals
                          that show the Unicode ones wrong
  --no-mouse              leave the mouse to the terminal, to select text
  --demo                  the offline demo, with made-up networks and people
  -v, --version           print the version
  -h, --help              print this help

Environment:
  HONK_NO_UPDATE_CHECK=1  do not check for new releases
  HONK_UPGRADE_HINT=cmd   the command that upgrades this copy: honk upgrade
                          names it instead of replacing honk (the Docker
                          image sets it to docker pull)

More: https://github.com/agustingianni/honk#readme`;

export function unknownCommandText(word: string): string {
  return `honk: unknown command "${word}". The commands are: ${COMMANDS.join(", ")}. Run honk --help for more.`;
}

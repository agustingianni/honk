// The JSON Schema of the config file, which honk.schema.json holds. A config that names
// it lets an editor check the file and show what each key does, as you type:
//
//   { "$schema": "https://raw.githubusercontent.com/agustingianni/honk/main/honk.schema.json", ... }
//
// The lists of values come from the code (actions, themes, auth methods), so a new action
// or theme only needs `bun run schema`. A new config key goes here too: configSchema.test.ts
// fails until it does. readConfigFile in config.ts stays the real check; the schema can
// only say what a single value looks like, not rules such as "tlsFingerprint needs TLS".

import { CTCP_TIMES, DCC_PASSIVE, DENSITIES, IMAGE_PREVIEW_MODES, IMAGE_PROTOCOLS, JOIN_PART_MODES, AUTH_METHODS } from "./types.ts";
import { ACTIONS, DEFAULT_BINDINGS } from "./keys.ts";
import { NOTIFICATION_PROTOCOLS } from "./notifyProtocol.ts";
import { TIME_FORMATS } from "./ui/timeFormat.ts";
import { builtinThemes } from "./themes/index.ts";

/** Where honk.schema.json is published. Configs name it in "$schema". */
export const SCHEMA_URL = "https://raw.githubusercontent.com/agustingianni/honk/main/honk.schema.json";

type Schema = Record<string, unknown>;

const bool = (description: string): Schema => ({ type: "boolean", description });
const text = (description: string): Schema => ({ type: "string", description });
const oneOf = (values: readonly string[], description: string): Schema => ({ enum: [...values], description });
const words = (description: string, item: Schema = { type: "string" }): Schema => ({ type: "array", items: item, description });
/** A command as a list of words, run with no shell. */
const command = (description?: string): Schema => ({
  type: "array",
  items: { type: "string" },
  prefixItems: [{ type: "string", minLength: 1 }],
  minItems: 1,
  ...(description ? { description } : {}),
});
const proxy = (description: string): Schema => ({
  type: "string",
  // JSON Schema patterns have no flag for case, so each letter takes both.
  // Spaces around the URL are fine: the URL parser drops them.
  pattern: "^\\s*([Ss][Oo][Cc][Kk][Ss]5[Hh]?|[Hh][Tt][Tt][Pp][Ss]?)://",
  description,
});
/**
 * `properties`, where each key in `keys` also takes null. The reader counts null as left
 * out for these keys, so the editor must not underline it:
 *
 *   nullable({ mouse: { type: "boolean" } }, ["mouse"]) -> { mouse: { type: ["boolean", "null"] } }
 */
function nullable(properties: Record<string, Schema>, keys: readonly string[]): Record<string, Schema> {
  const out = { ...properties };
  for (const key of keys) {
    const s = out[key];
    if (!s) throw new Error(`nullable: no key "${key}"`);
    out[key] = s.enum ? { ...s, enum: [...(s.enum as unknown[]), null] }
      : s.anyOf ? { ...s, anyOf: [...(s.anyOf as Schema[]), { type: "null" }] }
      : { ...s, type: [s.type, "null"] };
  }
  return out;
}

/** An object that takes only `properties`, so a misspelled key shows as an error. */
const object = (description: string, properties: Record<string, Schema>, required?: string[]): Schema => ({
  type: "object",
  description,
  properties,
  ...(required ? { required } : {}),
  additionalProperties: false,
});

/** The server keys whose reader counts null as left out. */
const NULLABLE_SERVER_KEYS = ["altNicks", "highlights", "ignore", "onConnect", "proxy", "images", "authMethod"] as const;

/** The top-level keys whose reader counts null as left out. "dcc" is one, but not its own keys. */
const NULLABLE_KEYS = [
  "servers", "notifications", "theme", "mouse", "ascii", "nickColumnMax", "pasteConfirmLines", "colorNamesInText",
  "joinPart", "density", "timestamps", "logs", "keys", "highlights", "ctcpReplies", "countBotUnread", "title",
  "ctcpTime", "linkCommand", "sendTyping", "lagThreshold", "dcc", "proxy", "images",
] as const;

function serverSchema(): Schema {
  return object(
    "One IRC server or bouncer.",
    nullable({
      id: text('A short name for the server, such as "libera". Its "name" when left out, else its host.'),
      name: text("The name the sidebar shows. The id when left out."),
      via: text('The bouncer this server goes through, such as "soju", shown next to its name.'),
      host: text('The server\'s host name or IP address, such as "irc.libera.chat".'),
      port: { type: "integer", minimum: 1, maximum: 65535, description: "6697 with TLS, 6667 without, when left out." },
      tls: bool("Connect with TLS. True when left out, unless the port is 6667."),
      nick: text("Your nick on this server."),
      altNicks: words('Nicks to try at login, in order, when the server refuses "nick", such as ["goose_", "gooseirc"].', {
        type: "string",
        pattern: "^\\S+$",
      }),
      regainNick: bool('When the server refused "nick" at login, take it back once it is free. On unless false.'),
      username: text("The user name sent at login. For a bouncer such as soju, it can pick the network: \"goose/libera\"."),
      realname: text("The real name others see in /whois."),
      password: text('Your account password. "passwordCommand" keeps it out of the file.'),
      passwordCommand: command('A command whose first line of output is "password", such as ["pass", "show", "libera"].'),
      serverPassword: text("The server password (PASS), for a server or bouncer that asks for one."),
      serverPasswordCommand: command('A command whose first line of output is "serverPassword".'),
      authMethod: oneOf(AUTH_METHODS, 'How to log in to your account: "sasl" (the default with a password), "scram", "saslExternal" (with "tlsCert" and "tlsKey") or "NickServ".'),
      allowPlaintextPassword: bool("Send the password without TLS to a host that is not this machine."),
      channels: words('The channels to join, such as ["#rust", "#honk"].'),
      autoConnect: bool("Connect to this server when honk starts. True when left out."),
      logExclude: words('Buffer names this server never writes to the log, such as ["#secret"].'),
      highlights: words('Words that make a channel line a mention on this server, like your nick does. They add to the top-level "highlights".', {
        type: "string",
        pattern: "\\S",
      }),
      ignore: words('Whose lines honk hides on this server: a nick or a nick!user@host mask, then the types, such as ["spambot", "*!*@1.2.3.4 ctcp"].'),
      onConnect: words('Slash commands run after each login, before the channels are joined, such as ["/mode goose +x", "/delay 2"].', {
        type: "string",
        pattern: "^/",
      }),
      tlsFingerprint: {
        type: "string",
        // honk drops every colon and space, so "6C BA ..." and a trailing space are fine too.
        pattern: "^[\\s:]*([0-9A-Fa-f][\\s:]*){64}$",
        description: 'The SHA-256 fingerprint of the server\'s certificate, "6C:BA:...:F2:A2". It replaces the certificate checks, for a bouncer with a self-signed certificate.',
      },
      tlsServerName: text('The host name to check the certificate against, when it is not "host", such as "irc.libera.chat" behind "ssh -L".'),
      tlsCert: text('The path to a client certificate (PEM), for "authMethod": "saslExternal". Relative to the config file.'),
      tlsKey: text('The path to the private key of "tlsCert" (PEM).'),
      proxy: proxy('A SOCKS5, HTTP or HTTPS proxy URL for this server, over the top-level "proxy", such as "socks5h://127.0.0.1:9050".'),
      images: object('Image previews on this server. "off" turns them off here only.', nullable({
        preview: oneOf(IMAGE_PREVIEW_MODES, '"click" (the default) loads an image only when you click it; "off" loads none.'),
      }, ["preview"])),
    }, NULLABLE_SERVER_KEYS),
    ["host"],
  );
}

function keysSchema(): Schema {
  const keyList: Schema = {
    anyOf: [
      { type: "array", items: { type: "string" } },
      { type: "string" },
      { const: false },
    ],
  };
  const properties = Object.fromEntries(
    ACTIONS.map((action) => {
      const { keys, does } = DEFAULT_BINDINGS[action];
      const description = `Keys that ${does}. Default: ${keys.map((k) => `"${k}"`).join(", ")}. [], "none" or false: no key.`;
      return [action, { ...keyList, description }];
    }),
  );
  return object('The keys of honk\'s actions, where they differ from the defaults, such as {"closeBuffer": ["ctrl+g"]}. See "Keys" in the README.', properties);
}

/** The schema of honk's config file. */
export function configSchema(): Schema {
  const themes = builtinThemes().map((t) => t.id);
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: SCHEMA_URL,
    title: "honk config",
    description: "The config file of honk, the terminal IRC client: ~/.config/honk/config.json.",
    type: "object",
    properties: nullable({
      $schema: text("The URL of this schema, for your editor."),
      servers: { type: "array", items: serverSchema(), description: "The servers honk knows." },
      notifications: {
        anyOf: [{ type: "boolean" }, { enum: [...NOTIFICATION_PROTOCOLS] }],
        description: 'Desktop notifications for mentions and DMs. On unless false. "osc9", "osc777" or "osc99" forces that escape sequence, for a terminal honk can\'t detect.',
      },
      theme: {
        anyOf: [{ enum: themes }, { type: "string" }],
        description: 'The color theme, such as "nord". A theme file in ~/.config/honk/themes/ adds its own name. Default: "tokyo-night".',
      },
      mouse: bool("Clicks, the hand pointer and wheel scrolling. On unless false. Off, a plain drag selects text in the terminal."),
      ascii: bool("Draw only ASCII symbols. When left out, honk decides from TERM."),
      nickColumnMax: { type: "integer", minimum: 8, maximum: 32, description: "The most cells the nick column takes. 16 when left out." },
      pasteConfirmLines: { type: "integer", minimum: 0, description: "A paste of more lines than this asks first. 5 when left out; 0 never asks." },
      colorNamesInText: bool("Draw the nicks and channel names in a message in their colors. True when left out."),
      joinPart: oneOf(JOIN_PART_MODES, 'Which join, part and quit lines a channel shows: "all" (the default), "smart" (only of people who talked in the last 10 minutes) or "none".'),
      density: oneOf(DENSITIES, 'A row of padding around the headers and bars: "comfortable" keeps it, "compact" drops it, "auto" (the default) drops it below 30 rows.'),
      timestamps: oneOf(TIME_FORMATS, 'The time on each chat line. "HH:mm" when left out.'),
      logs: object("The log of your chats on disk.", {
        enabled: bool("False turns the log off. True when left out."),
        retentionDays: { type: "integer", minimum: 0, description: "Days to keep chat lines. 0 (the default) keeps them forever." },
        eventRetentionDays: { type: "integer", minimum: 0, description: "Days to keep joins, parts, quits and nick changes. 30 when left out; 0 keeps them forever." },
        exclude: words('Buffer names never logged on any server, such as ["nickserv"].'),
      }),
      keys: keysSchema(),
      highlights: words('Words that make a channel line a mention on every server, like your nick does, such as ["honk", "deploy failed"].', {
        type: "string",
        pattern: "\\S",
      }),
      ctcpReplies: bool("Answer the CTCP queries VERSION, CLIENTINFO, PING and TIME. On unless false."),
      countBotUnread: bool("Count a bot's lines in the unread count. True when left out."),
      title: bool("Show the buffer on screen and the mentions waiting in the terminal title. On unless false."),
      ctcpTime: oneOf(CTCP_TIMES, 'The time a CTCP TIME reply tells: "utc" (the default) or "local", which gives your time zone.'),
      linkCommand: {
        anyOf: [command(), { const: false }],
        description: 'The command a clicked link opens with, such as ["/usr/bin/open", "-a", "Safari"]; honk adds the URL. false: a click opens nothing. Left out: open or xdg-open.',
      },
      sendTyping: bool("Send typing notices to the channel or DM you type in. Off when left out."),
      lagThreshold: {
        anyOf: [{ type: "number", minimum: 0 }, { const: false }],
        description: "Show the lag in the status bar when it is above this many seconds. 1 when left out; 0 always; false never.",
      },
      dcc: object('DCC: files and chats that other people offer you. Off unless "enabled" is true, since accepting shows the sender your IP address.', {
        enabled: bool("Show DCC offers you can accept."),
        downloads: { type: "string", minLength: 1, pattern: "\\S", description: 'The folder received files go to. "~/Downloads/honk" when left out.' },
        maxSizeMB: { type: "integer", minimum: 1, maximum: 1024 * 1024, description: "The largest file honk accepts, in MB. 100 when left out." },
        allowLan: bool("Accept offers from addresses on your own network and from this computer. Off when left out."),
        publicAddress: text('The IP address a file you send is offered from, such as "203.0.113.5".'),
        ports: {
          type: "array",
          items: { type: "integer", minimum: 1024, maximum: 65535 },
          minItems: 2,
          maxItems: 2,
          description: "The first and last port honk listens on for a file you send. [5000, 5010] when left out.",
        },
        passive: oneOf(DCC_PASSIVE, 'When a file you send goes by passive DCC: "auto" (the default) when your address is private, "always" or "never".'),
      }),
      proxy: proxy('A SOCKS5, HTTP or HTTPS proxy URL that every server without its own "proxy" connects through, such as "socks5h://127.0.0.1:9050" for Tor.'),
      images: object("Previews of image links in messages.", nullable({
        preview: oneOf(IMAGE_PREVIEW_MODES, '"click" (the default) loads an image only when you click it or type /preview; "off" loads none.'),
        protocol: oneOf(IMAGE_PROTOCOLS, 'How a preview draws pixels: "auto" (the default), "kitty", "sixel" or "blocks".'),
      }, ["preview", "protocol"])),
    }, NULLABLE_KEYS),
    additionalProperties: false,
  };
}

/** The text of honk.schema.json. */
export function configSchemaText(): string {
  return `${JSON.stringify(configSchema(), null, 2)}\n`;
}

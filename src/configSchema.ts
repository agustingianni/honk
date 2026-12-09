// The JSON Schema of the config file, which honk.schema.json holds. A config that names
// it lets an editor check the file and show what each key does, as you type:
//
//   { "$schema": "https://raw.githubusercontent.com/agustingianni/honk/main/honk.schema.json", ... }
//
// The lists of values come from the code (actions, themes, auth methods), so a new action
// or theme only needs `bun run schema`. A new top-level setting goes in SETTINGS
// (src/settings.ts), which gives its schema here; a new key of "servers" or of an object
// such as "dcc" goes here. configSchema.test.ts fails until it does. readConfig in
// config.ts stays the real check; the schema can only say what a single value looks
// like, not rules such as "tlsFingerprint needs TLS".

import { DCC_PASSIVE, IMAGE_PREVIEW_MODES, IMAGE_PROTOCOLS } from "./types.ts";
import { AUTH_METHODS } from "./irc/protocol/sasl.ts";
import { ACTIONS, DEFAULT_BINDINGS } from "./keys.ts";
import { MAX_DCC_SIZE_MB } from "./config.ts";
import { DEFAULT_DCC } from "./irc/dcc/settings.ts";
import { DEFAULT_LOG_SETTINGS } from "./log/log.ts";
import { allOrNull, bool, choice, command, nonBlank, object, orNull, proxy, type Schema, text, words } from "./schemaParts.ts";
import { SETTINGS, type Setting } from "./settings.ts";
import { docsUrl } from "./docsUrl.ts";

/** Where honk.schema.json is published. Configs name it in "$schema". */
export const SCHEMA_URL = "https://raw.githubusercontent.com/agustingianni/honk/main/honk.schema.json";

/** A channel name or key a JOIN can carry, as fitsJoin checks: not empty, no space, comma or line break. */
const joinWord: Schema = { minLength: 1, pattern: "^[^ ,\\r\\n\\u0000]+$" };

function serverSchema(): Schema {
  return object(
    "One IRC server or bouncer.",
    {
      id: text('A short name for the server, such as "libera". Its "name" when left out, else its host. Each server needs its own id.'),
      name: text("The name the sidebar shows. The id when left out."),
      via: text('The bouncer this server goes through, such as "soju", shown next to its name.'),
      host: text('The server\'s host name or IP address, such as "irc.libera.chat".'),
      port: { type: "integer", minimum: 1, maximum: 65535, description: "6697 with TLS, 6667 without, when left out." },
      tls: bool("Connect with TLS. True when left out, unless the port is 6667."),
      nick: text("Your nick on this server."),
      altNicks: orNull(words('Nicks to try at login, in order, when the server refuses "nick", such as ["goose_", "gooseirc"].', {
        type: "string",
        pattern: "^\\S+$",
      })),
      regainNick: bool('When the server refused "nick" at login, take it back once it is free. On unless false.'),
      username: text("The user name sent at login. For a bouncer such as soju, it can pick the network: \"goose/libera\"."),
      realname: text("The real name others see in /whois."),
      password: text('Your account password. "passwordCommand" keeps it out of the file.'),
      passwordCommand: command('A command whose first line of output is "password", such as ["pass", "show", "libera"].'),
      serverPassword: text("The server password (PASS), for a server or bouncer that asks for one."),
      serverPasswordCommand: command('A command whose first line of output is "serverPassword".'),
      authMethod: orNull(choice(AUTH_METHODS, 'How to log in to your account: "sasl" (the default with a password), "scram", "saslExternal" (with "tlsCert" and "tlsKey") or "NickServ".')),
      allowPlaintextPassword: bool("Send the password without TLS to a host that is not this machine."),
      channels: {
        type: "object",
        description: 'The channels to join, in order, each with its settings: {"#honk": {}, "#locked": {"key": "sekrit"}}.',
        propertyNames: joinWord,
        additionalProperties: {
          type: "object",
          properties: { key: { ...text("The channel's key (its password, mode +k), if it has one."), ...joinWord } },
          additionalProperties: false,
        },
      },
      autoConnect: bool("Connect to this server when honk starts. True when left out."),
      logExclude: words('Buffer names this server never writes to the log, such as ["#secret"].'),
      highlights: orNull(words('Words that make a channel line a mention on this server, like your nick does. They add to the top-level "highlights".', nonBlank)),
      ignore: orNull(words('Whose lines honk hides on this server: a nick or a nick!user@host mask, then the types, such as ["spambot", "*!*@1.2.3.4 ctcp"].')),
      bridges: orNull(words('Bridge bots on this server, by nick, such as ["d"]. A line "<alice> hi" from one in a channel shows as from alice.')),
      onConnect: orNull(words('Slash commands run after each login, before the channels are joined, such as ["/mode goose +x", "/delay 2"].', {
        type: "string",
        pattern: "^/",
      })),
      tlsFingerprint: {
        type: "string",
        // honk drops every colon and space, so "6C BA ..." and a trailing space are fine too.
        pattern: "^[\\s:]*([0-9A-Fa-f][\\s:]*){64}$",
        description: 'The SHA-256 fingerprint of the server\'s certificate, "6C:BA:...:F2:A2". It replaces the certificate checks, for a bouncer with a self-signed certificate.',
      },
      tlsServerName: text('The host name to check the certificate against, when it is not "host", such as "irc.libera.chat" behind "ssh -L".'),
      tlsCert: text('The path to a client certificate (PEM), for "authMethod": "saslExternal". Relative to the config file.'),
      tlsKey: text('The path to the private key of "tlsCert" (PEM).'),
      proxy: orNull(proxy('A SOCKS5, HTTP or HTTPS proxy URL for this server, over the top-level "proxy", such as "socks5h://127.0.0.1:9050".')),
      images: orNull(object('Image previews on this server. "off" turns them off here only.', allOrNull({
        preview: choice(IMAGE_PREVIEW_MODES, '"click" (the default) loads an image only when you click it; "off" loads none.'),
      }))),
    },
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
      const defaults = keys.length > 0 ? keys.map((k) => `"${k}"`).join(", ") : "no key";
      const description = `Keys that ${does}. Default: ${defaults}. [], "none" or false: no key.`;
      return [action, { ...keyList, description }];
    }),
  );
  return object('The keys of honk\'s actions, where they differ from the defaults, such as {"closeBuffer": ["ctrl+g"]}. See ' + docsUrl("using/keys/#change-the-keys") + ".", properties);
}

/**
 * The schema of one setting: its own, with null, and its default when it has one:
 *
 *   SETTINGS.bell -> { anyOf: [{ type: "boolean" }, { type: "null" }], description: "...", default: false }
 */
function settingSchema(setting: Setting<unknown>): Schema {
  return { ...orNull(setting.schema()), ...(setting.default === undefined ? {} : { default: setting.default }) };
}

/** The schema of honk's config file. */
export function configSchema(): Schema {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: SCHEMA_URL,
    title: "honk config",
    description: "The config file of honk, the terminal IRC client: ~/.config/honk/config.json.",
    type: "object",
    properties: {
      $schema: text("The URL of this schema, for your editor."),
      // honk counts null as left out for each top-level key.
      servers: orNull({ type: "array", items: serverSchema(), description: "The servers honk knows." }),
      ...Object.fromEntries(Object.entries(SETTINGS).map(([key, setting]) => [key, settingSchema(setting)])),
      ...allOrNull({
        logs: object("The log of your chats on disk.", {
          enabled: bool("False turns the log off. True when left out."),
          retentionDays: { type: "integer", minimum: 0, description: `Days to keep chat lines. ${DEFAULT_LOG_SETTINGS.retentionDays} when left out; 0 keeps them forever.` },
          eventRetentionDays: { type: "integer", minimum: 0, description: `Days to keep joins, parts, quits and nick changes. ${DEFAULT_LOG_SETTINGS.eventRetentionDays} when left out; 0 keeps them forever.` },
          exclude: words('Buffer names never logged on any server, such as ["nickserv"].'),
        }),
        keys: keysSchema(),
        dcc: object('DCC: files and chats that other people offer you. Off unless "enabled" is true, since accepting shows the sender your IP address.', {
          enabled: bool("Show DCC offers you can accept."),
          // Not DEFAULT_DCC.downloads: it holds the home folder of whoever runs `bun run schema`.
          downloads: { ...nonBlank, description: 'The folder received files go to. "~/Downloads/honk" when left out.' },
          maxSizeMB: {
            type: "integer",
            minimum: 1,
            maximum: MAX_DCC_SIZE_MB,
            description: `The largest file honk accepts, in MB. ${DEFAULT_DCC.maxSizeMB} when left out.`,
          },
          allowLan: bool("Accept offers from addresses on your own network and from this computer. Off when left out."),
          publicAddress: text('The IP address a file you send is offered from, such as "203.0.113.5".'),
          ports: {
            type: "array",
            items: { type: "integer", minimum: 1024, maximum: 65535 },
            minItems: 2,
            maxItems: 2,
            description: `The first and last port honk listens on for a file you send. ${JSON.stringify(DEFAULT_DCC.ports).replace(",", ", ")} when left out.`,
          },
          passive: choice(DCC_PASSIVE, 'When a file you send goes by passive DCC: "auto" (the default) when your address is private, "always" or "never".'),
        }),
        images: object("Previews of image links in messages.", allOrNull({
          preview: choice(IMAGE_PREVIEW_MODES, '"click" (the default) loads an image only when you click it or type /preview; "off" loads none.'),
          protocol: choice(IMAGE_PROTOCOLS, 'How a preview draws pixels: "auto" (the default), "kitty", "sixel" or "blocks".'),
        })),
      }),
    },
    additionalProperties: false,
  };
}

/** The text of honk.schema.json. */
export function configSchemaText(): string {
  return `${JSON.stringify(configSchema(), null, 2)}\n`;
}

import { shownPath } from "./shownPath.ts";
import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { isIP } from "node:net";
import { homedir } from "node:os";
import { createSecureContext } from "node:tls";
import { dirname, join, resolve } from "node:path";
import { isIrcUrl, mergeChannels, parseConnectArgs, resolvePort, type ConnectTarget } from "./connectTarget.ts";
import { DEFAULT_LOG_SETTINGS, type LogSettings } from "./log/log.ts";
import {
  type AppConfig,
  type AppDisplay,
  DCC_PASSIVE,
  type DccSettings,
  IMAGE_PREVIEW_MODES,
  IMAGE_PROTOCOLS,
  type ImagePreviewMode,
  type ImageSettings,
  type ServerConfig,
} from "./types.ts";
import { AUTH_METHODS, type AuthMethod } from "./irc/protocol/sasl.ts";
import { FINGERPRINT_EXAMPLE, parseFingerprint } from "./irc/protocol/certErrors.ts";
import { onConnectDelay } from "./irc/onConnectLine.ts";
import { onionProblem, parseProxyUrl } from "./irc/protocol/socks5.ts";
import { stsHost } from "./irc/protocol/sts.ts";
import { parseIgnoreList } from "./irc/ignore.ts";
import { DEFAULT_DCC } from "./irc/dcc/settings.ts";
import { addressScope, unmapped } from "./net/addressScope.ts";
import { appDisplay, readSettings, SETTING_KEYS, settingOf, SETTINGS, type SettingKey, type SettingValues, valueInEffect } from "./settings.ts";
import { checkCommand, ConfigError, isNameList, oneOf, readHighlights, readProxy } from "./configValues.ts";
import { fitsJoin } from "./irc/protocol/splitter.ts";

export function defaultNick(): string {
  return process.env.USER || "guest";
}

/** Id for a server added by host alone (/connect, --server): the full host, so hosts never collide. */
export function serverIdFromHost(host: string): string {
  return host.toLowerCase();
}

/** The id for a new server: its host, or "host:port" when another server has that id. */
export function newServerId(host: string, port: number, taken: (id: string) => boolean): string {
  const id = serverIdFromHost(host);
  return taken(id) ? `${id}:${port}` : id;
}

export function sameHost(a: string | undefined, b: string | undefined): boolean {
  return a !== undefined && b !== undefined && a.toLowerCase() === b.toLowerCase();
}

/** The methods that log in with SASL, so --sasl keeps them. */
const isSasl = (m: AuthMethod | undefined): boolean => m === "sasl" || m === "scram" || m === "saslExternal";

/**
 * How honk logs in to a config entry: its "authMethod", else "sasl" when it has a
 * password, else not at all. /save uses it too, to leave out an "authMethod" the file
 * already means (see loginKeys).
 */
export function authMethodOf(s: { authMethod?: AuthMethod; password?: string; passwordCommand?: string[] }): AuthMethod | undefined {
  return s.authMethod ?? (s.password || s.passwordCommand ? "sasl" : undefined);
}

/** True if `config` is the server at `host`, and at `port` when one is given. */
export function matchesHost(config: Pick<ServerConfig, "host" | "port">, host: string, port: number | undefined): boolean {
  return sameHost(config.host, host) && (port === undefined || config.port === port);
}

/**
 * True if `config` is the server that /connect or a URL names: the same host, and the
 * same port when one is given. TLS only one way: "-ssl" or "ircs://" never picks a
 * plain-text server, while "-notls host port" picks the TLS one on that port, which the
 * caller then switches to plain text (the "does not offer TLS" stop says to type it).
 * An "irc://" URL is not -notls: it picks a TLS server too (see ConnectTarget.plainIfNew).
 */
function matchesTarget(config: Pick<ServerConfig, "host" | "port" | "tls">, target: Pick<ConnectTarget, "host" | "port" | "tls">): boolean {
  if (!matchesHost(config, target.host, target.port)) return false;
  const tls = resolvePort(config).tls;
  if (target.tls === true) return tls;
  if (target.tls === false) return !tls || target.port !== undefined;
  return true;
}

/**
 * The servers in `items` that /connect or a URL names (matchesTarget), the ones on the
 * target's own port and TLS first: "irc://host/" names a plain-text server on 6667
 * before a TLS server on that host.
 */
export function serversFor<T>(
  items: Iterable<T>,
  target: Pick<ConnectTarget, "host" | "port" | "tls" | "plainIfNew">,
  configOf: (item: T) => Pick<ServerConfig, "host" | "port" | "tls">,
): T[] {
  const { port, tls } = resolvePort(target);
  const exact = (item: T) => {
    const at = resolvePort(configOf(item));
    return at.port === port && at.tls === tls;
  };
  const matching = [...items].filter((item) => matchesTarget(configOf(item), target));
  return [...matching.filter(exact), ...matching.filter((item) => !exact(item))];
}

/**
 * The flags that take no value: "--ascii ircs://host" leaves the URL as the server. Each
 * setting whose flag is "boolean" is one.
 */
const SWITCHES = new Set<string>([
  "sasl",
  "tls",
  "demo",
  "help",
  "version",
  ...SETTING_KEYS.filter((key) => settingOf(key).flag === "boolean"),
]);

function parseArgs(argv: string[]) {
  const flags: Record<string, string | boolean | string[]> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    if (key.startsWith("no-")) {
      flags[key.slice(3)] = false;
      continue;
    }
    const next = argv[i + 1];
    if (SWITCHES.has(key) || next === undefined || next.startsWith("--")) {
      flags[key] = true;
    } else {
      i++;
      if (key === "channel") {
        const list = (flags[key] as string[] | undefined) ?? [];
        list.push(next);
        flags[key] = list;
      } else {
        flags[key] = next;
      }
    }
  }
  return flags;
}

/**
 * The settings a flag on the command line sets for this run, as loadConfig applies them.
 * The file's value for them waits for a start without the flag:
 *
 *   flaggedSettings(["--theme", "nord", "--no-mouse"]) -> ["theme", "mouse"]
 */
export function flaggedSettings(argv: readonly string[]): SettingKey[] {
  const flags = parseArgs([...argv]);
  return SETTING_KEYS.filter((key) => {
    const flag = settingOf(key).flag;
    return flag !== undefined && typeof flags[key] === flag;
  });
}

/**
 * The values the flags in `argv` give their settings. They win over the file's:
 *
 *   flagValues(["--theme", "nord", "--no-mouse"]) -> { theme: "nord", mouse: false }
 */
export function flagValues(argv: readonly string[]): Partial<SettingValues> {
  const flags = parseArgs([...argv]);
  return Object.fromEntries(flaggedSettings(argv).map((key) => [key, flags[key]]));
}

/**
 * A server's "altNicks" list (#364): the nicks to try at login, in order, when "nick" is
 * refused. A nick with a space would turn NICK into another command, so it is an error.
 */
function readAltNicks(path: string, value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isNameList(value) || value.some((v) => v === "" || /\s/.test(v))) {
    throw new ConfigError(`${path}: "altNicks" must be a list of nicks, such as ["goose_", "gooseirc"], with no space in a nick`);
  }
  return value.length > 0 ? value : undefined;
}

/**
 * A server's "regainNick" (#469): on unless false, so only false is kept. Anything but
 * true or false is an error.
 */
function readRegainNick(path: string, value: unknown): false | undefined {
  if (value === undefined || value === true) return undefined;
  if (value === false) return false;
  throw new ConfigError(`${path}: "regainNick" must be true or false, not ${JSON.stringify(value)}`);
}

/**
 * A server's "onConnect" list (#363): slash commands honk runs after each login, before
 * it joins the channels. A line without "/" would be chat text with no Buffer, so it is
 * an error.
 */
function readOnConnect(path: string, value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isNameList(value)) {
    throw new ConfigError(`${path}: "onConnect" must be a list of slash commands, such as ["/mode goose +x"]`);
  }
  const bad = value.findIndex((v) => !v.startsWith("/"));
  if (bad !== -1) {
    // By its number only: the line may hold a password, or be one.
    throw new ConfigError(`${path}: "onConnect" line ${bad + 1} is not a slash command: it must start with "/", such as "/mode goose +x"`);
  }
  const badDelay = value.findIndex((v) => onConnectDelay(v) === null);
  if (badDelay !== -1) {
    throw new ConfigError(
      `${path}: "onConnect" line ${badDelay + 1}: /delay takes the seconds to wait, more than 0 and at most 60, such as "/delay 2"`,
    );
  }
  return value.length > 0 ? value : undefined;
}

/**
 * A server's "ignore" list (#361): entries such as ["spambot", "*!*@1.2.3.4 ctcp"]. An
 * entry with a type honk does not know is an error, so a typo never hides too much.
 */
function readIgnore(path: string, value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  const example = '["spambot", "*!*@1.2.3.4 ctcp"]';
  if (!isNameList(value)) throw new ConfigError(`${path}: "ignore" must be a list of masks, such as ${example}`);
  try {
    parseIgnoreList(value);
  } catch (err) {
    throw new ConfigError(`${path}: "ignore" has a wrong entry ${(err as Error).message}`);
  }
  return value.map((v) => v.trim());
}

/**
 * A server's "bridges" list (#769): the nicks of its Bridge bots, such as ["d"]. A mask
 * or an entry with a space is an error.
 */
function readBridges(path: string, value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  // A nick only: the Log keeps no user or host to match a mask against.
  if (!isNameList(value) || value.some((v) => v.trim() === "" || /[\s!@*?]/.test(v.trim()))) {
    throw new ConfigError(`${path}: "bridges" must be a list of nicks, such as ["d"]`);
  }
  return value.map((v) => v.trim());
}

/**
 * The "logs" object, with defaults for the keys it leaves out:
 *
 *   "logs": { "enabled": true, "retentionDays": 0, "eventRetentionDays": 30, "exclude": ["nickserv"] }
 */
function readLogSettings(path: string, value: unknown): LogSettings {
  if (value === undefined || value === null) return DEFAULT_LOG_SETTINGS;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new ConfigError(`${path}: "logs" must be an object, such as {"enabled": true}`);
  }
  const logs = value as Record<string, unknown>;
  const settings = { ...DEFAULT_LOG_SETTINGS };
  if (logs.enabled !== undefined) {
    if (typeof logs.enabled !== "boolean") {
      throw new ConfigError(`${path}: "logs.enabled" must be true or false`);
    }
    settings.enabled = logs.enabled;
  }
  for (const key of ["retentionDays", "eventRetentionDays"] as const) {
    const days = logs[key];
    if (days === undefined) continue;
    if (typeof days !== "number" || !Number.isInteger(days) || days < 0) {
      throw new ConfigError(`${path}: "logs.${key}" must be a whole number of days, 0 for forever`);
    }
    settings[key] = days;
  }
  if (logs.exclude !== undefined) {
    if (!isNameList(logs.exclude)) {
      throw new ConfigError(`${path}: "logs.exclude" must be a list of names, such as ["nickserv"]`);
    }
    settings.exclude = logs.exclude;
  }
  return settings;
}

/** The largest "maxSizeMB": 1 TB, so the bytes stay a whole number a JS number holds. */
export const MAX_DCC_SIZE_MB = 1024 * 1024;

/**
 * The "dcc" object, with defaults for the keys it leaves out:
 *
 *   "dcc": { "enabled": true, "downloads": "~/Downloads/honk", "maxSizeMB": 100, "allowLan": false,
 *            "publicAddress": "203.0.113.5", "ports": [5000, 5010], "passive": "auto" }
 *
 * A relative "downloads" starts at the config file's folder, like "tlsCert".
 */
function readDccSettings(path: string, value: unknown): DccSettings | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new ConfigError(`${path}: "dcc" must be an object, such as {"enabled": true}`);
  }
  const dcc = value as Record<string, unknown>;
  const settings = { ...DEFAULT_DCC };
  for (const key of ["enabled", "allowLan"] as const) {
    if (dcc[key] === undefined) continue;
    if (typeof dcc[key] !== "boolean") throw new ConfigError(`${path}: "dcc.${key}" must be true or false`);
    settings[key] = dcc[key];
  }
  if (dcc.downloads !== undefined) {
    if (typeof dcc.downloads !== "string" || dcc.downloads.trim() === "") {
      throw new ConfigError(`${path}: "dcc.downloads" must be a folder, such as "~/Downloads/honk"`);
    }
    settings.downloads = configRelativePath(path, dcc.downloads);
  }
  if (dcc.maxSizeMB !== undefined) {
    const mb = dcc.maxSizeMB;
    if (typeof mb !== "number" || !Number.isInteger(mb) || mb < 1 || mb > MAX_DCC_SIZE_MB) {
      throw new ConfigError(`${path}: "dcc.maxSizeMB" must be a whole number of MB from 1 to ${MAX_DCC_SIZE_MB}`);
    }
    settings.maxSizeMB = mb;
  }
  if (dcc.publicAddress !== undefined) {
    // An IP address, never a host name: honk would have to look it up, and the offer
    // can only carry an address.
    const address = typeof dcc.publicAddress === "string" ? unmapped(dcc.publicAddress.trim().toLowerCase()) : "";
    if (isIP(address) === 0 || address.includes("%")) {
      throw new ConfigError(`${path}: "dcc.publicAddress" must be an IP address, such as "203.0.113.5"`);
    }
    // Nobody can connect to these: an offer from them would only fail.
    if (["0.0.0.0", "::"].includes(address) || ["loopback", "linklocal"].includes(addressScope(address, {}))) {
      throw new ConfigError(`${path}: "dcc.publicAddress" must be an address others can reach, not ${address}`);
    }
    settings.publicAddress = address;
  }
  if (dcc.ports !== undefined) {
    const p = dcc.ports;
    const port = (n: unknown) => typeof n === "number" && Number.isInteger(n) && n >= 1024 && n <= 65535;
    if (!Array.isArray(p) || p.length !== 2 || !port(p[0]) || !port(p[1]) || p[0] > p[1]) {
      throw new ConfigError(`${path}: "dcc.ports" must be the first and last port, from 1024 to 65535, such as [5000, 5010]`);
    }
    settings.ports = [p[0], p[1]];
  }
  // Like the other "dcc" keys, null is an error, not "left out".
  const passive = oneOf(path, "dcc.passive", DCC_PASSIVE, dcc.passive, false);
  if (passive !== undefined) settings.passive = passive;
  return settings;
}

/** The "images" settings when the config leaves them out. */
const DEFAULT_IMAGE_SETTINGS: ImageSettings = { preview: "click", protocol: "auto" };

/** The "images" keys the file sets, checked. loadConfig fills in the rest. */
function readImageSettings(path: string, value: unknown): Partial<ImageSettings> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new ConfigError(`${path}: "images" must be an object, such as {"preview": "off"}`);
  }
  const images = value as Record<string, unknown>;
  const preview = oneOf(path, "images.preview", IMAGE_PREVIEW_MODES, images.preview);
  const protocol = oneOf(path, "images.protocol", IMAGE_PROTOCOLS, images.protocol);
  return { ...(preview && { preview }), ...(protocol && { protocol }) };
}

/**
 * A server's own "images" (#545), checked. Only "preview": "protocol" depends on the
 * terminal, not on the server. Left out or null, the server has none:
 *
 *   readServerImages("honk.json", { preview: "off" }, "bnc.example") -> { preview: "off" }
 *   readServerImages("honk.json", { preview: "auto" }, "bnc.example")
 *   // honk.json: "images.preview" of bnc.example must be "click" or "off", not "auto"
 */
function readServerImages(path: string, value: unknown, host: string): ServerConfig["images"] {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new ConfigError(`${path}: "images" of ${host} must be an object, such as {"preview": "off"}`);
  }
  const { preview, protocol, ...rest } = value as Record<string, unknown>;
  if (protocol !== undefined && protocol !== null) {
    throw new ConfigError(`${path}: "images.protocol" of ${host} can't be set on a server, only at the top level: it depends on the terminal, not on the server`);
  }
  // A typo such as "Preview" would leave previews on where you wanted them off.
  const [unknown] = Object.keys(rest);
  if (unknown !== undefined) {
    throw new ConfigError(`${path}: "images" of ${host} has an unknown key ${JSON.stringify(unknown)}: a server takes only "preview"`);
  }
  if (preview === undefined || preview === null) return undefined;
  if (!IMAGE_PREVIEW_MODES.includes(preview as ImagePreviewMode)) {
    const modes = IMAGE_PREVIEW_MODES.map((m) => `"${m}"`).join(" or ");
    throw new ConfigError(`${path}: "images.preview" of ${host} must be ${modes}, not ${JSON.stringify(preview)}`);
  }
  return { preview: preview as ImagePreviewMode };
}

/** `file` from the config: "~/" is the home folder, and a relative path starts at the config file's folder. */
function configRelativePath(configPath: string, file: string): string {
  return file.startsWith("~/") ? join(homedir(), file.slice(2)) : resolve(dirname(configPath), file);
}

/**
 * Throws a ConfigError when `key` is set on a server without TLS: there is no
 * certificate then, so the key would be ignored without a word.
 */
function requireTls(path: string, key: string, s: ServerConfig): void {
  if (!resolvePort({ port: s.port, tls: s.tls }).tls) {
    throw new ConfigError(`${path}: "${key}" needs TLS, but ${s.host} is set to plain text ("tls": false or port 6667)`);
  }
}

/**
 * A server's "tlsServerName" (#489), in the form stsHost gives a host: lower case,
 * punycode, no trailing dot. "IRC.Libera.Chat." -> "irc.libera.chat". Throws a
 * ConfigError for a value that is no host name, such as an IP address (RFC 6066 has
 * no SNI for one), and for a server without TLS.
 */
function readServerName(path: string, s: ServerConfig): string {
  const value: unknown = s.tlsServerName;
  // domainToASCII in stsHost drops a space or control character at the ends.
  const name = typeof value === "string" && !/[\s\x00-\x1f\x7f]/.test(value) ? stsHost(value) : undefined;
  // Labels of letters, digits, "-" and "_", as the certificate check compares them: no
  // port, scheme or wildcard.
  if (name === undefined || !/^[a-z0-9_][a-z0-9_-]*(\.[a-z0-9_][a-z0-9_-]*)*$/.test(name)) {
    throw new ConfigError(`${path}: "tlsServerName" must be a host name, such as "irc.libera.chat", not ${JSON.stringify(value)}`);
  }
  requireTls(path, "tlsServerName", s);
  return name;
}

/**
 * The PEM text of a server's "tlsCert" and "tlsKey", for SASL EXTERNAL (#157), or
 * undefined when it has neither. Throws a ConfigError when only one is set, when one
 * can't be read, or when they are not a certificate and its key.
 */
function readClientCert(path: string, s: ServerConfig): ServerConfig["clientCert"] {
  if (s.tlsCert === undefined && s.tlsKey === undefined) return undefined;
  if (typeof s.tlsCert !== "string" || typeof s.tlsKey !== "string") {
    throw new ConfigError(`${path}: "tlsCert" and "tlsKey" go together: give both, as paths to PEM files`);
  }
  const [certPath, keyPath] = [configRelativePath(path, s.tlsCert), configRelativePath(path, s.tlsKey)];
  const read = (key: "tlsCert" | "tlsKey", full: string) => {
    try {
      return readFileSync(full, "utf-8");
    } catch (err) {
      throw new ConfigError(`${path}: can't read "${key}" ${full}: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`);
    }
  };
  const pair = { cert: read("tlsCert", certPath), key: read("tlsKey", keyPath) };
  // Checked now: at connect time OpenSSL's error would look like a network failure.
  try {
    createSecureContext(pair);
  } catch (err) {
    throw new ConfigError(
      (err as NodeJS.ErrnoException).code === "ERR_OSSL_X509_KEY_VALUES_MISMATCH"
        ? `${path}: the key in "tlsKey" ${keyPath} does not belong to the certificate in "tlsCert" ${certPath}`
        : `${path}: "tlsCert" ${certPath} and "tlsKey" ${keyPath} must be a certificate and its private key, as PEM files`,
    );
  }
  return pair;
}

/**
 * The "servers" list, with each entry an object. Null or left out is no servers. Throws a
 * ConfigError for anything else, so a typo never starts honk with no server and no error:
 *
 *   readServerList("honk.json", [null])
 *     -> throws: honk.json: server 1 must be an object, such as {"host": "irc.libera.chat"}, not null
 */
function readServerList(path: string, value: unknown): ServerConfig[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new ConfigError(`${path}: "servers" must be a list of servers, such as [{"host": "irc.libera.chat"}]`);
  }
  value.forEach((s: unknown, idx) => checkServerEntry(path, s, idx));
  return value as ServerConfig[];
}

const SERVER_STRINGS = ["id", "name", "via", "host", "nick", "username", "realname", "password", "serverPassword"] as const;
const SERVER_BOOLEANS = ["tls", "autoConnect", "allowPlaintextPassword"] as const;

/**
 * Throws a ConfigError when two server entries get the same id, given as `ids` in the
 * order of the entries (see configEntryId). The IrcManager would merge them into one
 * Server, and one account would be gone with no message (#659). honk does not rename one: an id that changes when you reorder the
 * entries would move its Lines in the Log (docs/adr/0002).
 *
 *   checkUniqueIds("honk.json", ["Libera", "Libera"])
 *     -> throws: honk.json: servers 1 and 2 both get the id "Libera": give each one its own "id", such as "id": "Libera-2"
 */
function checkUniqueIds(path: string, ids: readonly string[]): void {
  const firstAt = new Map<string, number>();
  for (const [idx, id] of ids.entries()) {
    const first = firstAt.get(id);
    if (first !== undefined) {
      throw new ConfigError(
        `${path}: servers ${first + 1} and ${idx + 1} both get the id ${JSON.stringify(id)}: give each one its own "id", such as "id": ${JSON.stringify(`${id}-2`)}`,
      );
    }
    firstAt.set(id, idx);
  }
}

/** Keys whose value never goes into an error message. */
const SERVER_SECRETS: readonly string[] = ["password", "serverPassword"];

/**
 * Throws a ConfigError unless server entry `s`, at `idx` in the list, is an object with a
 * "host", whose plain values have the types honk.schema.json gives them. Unlike the
 * schema, null is the same as leaving a key out, as it was before these checks. The
 * other keys have their own read functions in readConfig:
 *
 *   checkServerEntry("honk.json", {"host": "irc.libera.chat", "port": "6697"}, 0)
 *     -> throws: honk.json: "port" of irc.libera.chat must be a whole number from 1 to 65535, not "6697"
 */
function checkServerEntry(path: string, s: unknown, idx: number): void {
  if (typeof s !== "object" || s === null || Array.isArray(s)) {
    throw new ConfigError(`${path}: server ${idx + 1} must be an object, such as {"host": "irc.libera.chat"}, not ${JSON.stringify(s)}`);
  }
  const entry = s as Record<string, unknown>;
  const given = (key: string) => entry[key] !== undefined && entry[key] !== null;
  const where = typeof entry.host === "string" ? entry.host : `server ${idx + 1}`;
  const mustBe = (key: string, what: string) => {
    const shown = SERVER_SECRETS.includes(key) ? "" : `, not ${JSON.stringify(entry[key])}`;
    return new ConfigError(`${path}: "${key}" of ${where} must be ${what}${shown}`);
  };
  for (const key of SERVER_STRINGS) {
    if (given(key) && typeof entry[key] !== "string") throw mustBe(key, "a string");
  }
  if (!given("host")) throw new ConfigError(`${path}: server ${idx + 1} needs a "host", such as "irc.libera.chat"`);
  for (const key of SERVER_BOOLEANS) {
    if (given(key) && typeof entry[key] !== "boolean") throw mustBe(key, "true or false");
  }
  const port = entry.port;
  if (given("port") && !(typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65535)) {
    throw mustBe("port", "a whole number from 1 to 65535");
  }
  // Null too: readConfig passes "logExclude" on as it is.
  if (entry.logExclude !== undefined && !isNameList(entry.logExclude)) throw mustBe("logExclude", 'a list of names, such as ["#secret"]');
}

/**
 * The "channels" of a server: a map from each channel to its settings, in the order honk
 * joins them. A channel with a key (a channel password, +k) gives it as "key":
 *
 *   {"#honk": {}, "#locked": {"key": "sekrit"}}
 *     -> channels ["#honk", "#locked"], channelKeys {"#locked": "sekrit"}
 *
 * The list of honk 0.3, ["#honk"], is an error that shows the map to write.
 * An error never shows a key.
 */
export function readChannels(
  path: string,
  host: string,
  value: unknown,
): { channels: string[]; channelKeys?: Record<string, string> } {
  if (value === undefined || value === null) return { channels: [] };
  const where = `"channels" of ${host}`;
  if (Array.isArray(value)) {
    const names = value.filter((c) => typeof c === "string").map((c) => `${JSON.stringify(c)}: {}`);
    const map = names.length > 0 ? `{ ${names.join(", ")} }` : "{}";
    throw new ConfigError(`${path}: ${where} is a list. Write it as a map of channels: "channels": ${map}`);
  }
  if (!isObject(value)) {
    throw new ConfigError(`${path}: ${where} must be a map of channels, such as {"#honk": {}, "#locked": {"key": "sekrit"}}`);
  }
  const channels: string[] = [];
  const channelKeys: Record<string, string> = {};
  // By lowercase: the server's casemapping is not known yet, and every one folds A-Z.
  const seen = new Map<string, string>();
  for (const [name, settings] of Object.entries(value)) {
    if (name.trim() === "" || !fitsJoin({ name })) {
      throw new ConfigError(`${path}: ${where} has ${JSON.stringify(name)}, which can't be a channel: no spaces, commas or line breaks`);
    }
    const twin = seen.get(name.toLowerCase());
    if (twin !== undefined) {
      throw new ConfigError(`${path}: ${where} has ${JSON.stringify(twin)} and ${JSON.stringify(name)}, one channel to the server: keep one`);
    }
    seen.set(name.toLowerCase(), name);
    if (!isObject(settings)) {
      throw new ConfigError(`${path}: ${JSON.stringify(name)} in ${where} must be {} or {"key": "..."}`);
    }
    for (const setting of Object.keys(settings)) {
      if (setting !== "key") throw new ConfigError(`${path}: ${JSON.stringify(name)} in ${where} has ${JSON.stringify(setting)}: a channel takes only "key"`);
    }
    const key = settings.key;
    if (key !== undefined && (typeof key !== "string" || key === "" || !fitsJoin({ name, key }))) {
      throw new ConfigError(`${path}: the "key" of ${JSON.stringify(name)} in ${where} must be text with no spaces, commas or line breaks`);
    }
    channels.push(name);
    if (key !== undefined) channelKeys[name] = key;
  }
  return Object.keys(channelKeys).length > 0 ? { channels, channelKeys } : { channels };
}

/** A JSON object, not an array or null. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readConfigFile(path: string): AppConfig | null {
  if (!existsSync(path)) return null;
  const raw = readFileSync(path, "utf-8");
  let parsed: Partial<AppConfig>;
  try {
    parsed = JSON.parse(raw) as Partial<AppConfig>;
  } catch (err) {
    throw new ConfigError(`${path} is not valid JSON: ${jsonErrorReason(err)}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ConfigError(`${path} must hold a JSON object, such as {"servers": [...]}`);
  }
  return readConfig(path, parsed);
}

/**
 * The config in `parsed`, the JSON object of the file at `path`, checked. Throws a
 * ConfigError that says what is wrong. It never changes `parsed`. "keys" is passed on
 * unchecked: those are the Client's (startClientSettings checks them). configSchema.test.ts
 * records the keys it reads, to check that honk.schema.json has the same keys.
 */
export function readConfig(path: string, parsed: Partial<AppConfig>): AppConfig {
  const settings = readSettings(path, parsed as Record<string, unknown>);
  const servers = readServerList(path, parsed.servers);
  const logs = readLogSettings(path, parsed.logs);
  const dcc = readDccSettings(path, parsed.dcc);
  const images = readImageSettings(path, parsed.images);
  // The values of each server that need more than a type check, in their checked form.
  // `parsed` itself is never changed.
  const checked = servers.map((s) => {
    // Kept in the form Bun prints, so a message can show it as it is.
    const tlsFingerprint = s.tlsFingerprint === undefined ? undefined : parseFingerprint(s.tlsFingerprint);
    if (s.tlsFingerprint !== undefined) {
      if (tlsFingerprint === undefined) {
        throw new ConfigError(
          `${path}: "tlsFingerprint" must be ${FINGERPRINT_EXAMPLE}, not ${JSON.stringify(s.tlsFingerprint)}`,
        );
      }
      requireTls(path, "tlsFingerprint", s);
    }
    const tlsServerName = s.tlsServerName === undefined ? undefined : readServerName(path, s);
    const authMethod = oneOf(path, "authMethod", AUTH_METHODS, s.authMethod);
    for (const [key, command] of [["password", "passwordCommand"], ["serverPassword", "serverPasswordCommand"]] as const) {
      const argv: unknown = s[command];
      if (argv !== undefined) checkCommand(path, command, '["pass", "show", "libera"]', argv);
      if (s[key] !== undefined && s[command] !== undefined) {
        throw new ConfigError(`${path}: ${s.host} has both "${key}" and "${command}": keep one`);
      }
    }
    const via = s.proxy ?? settings.proxy;
    const parsedVia = typeof via === "string" ? parseProxyUrl(via) : undefined;
    const onion = typeof parsedVia === "object" ? onionProblem(parsedVia, s.host) : undefined;
    if (onion) throw new ConfigError(`${path}: ${onion}, such as ${JSON.stringify(String(via).replace(/^socks5:/i, "socks5h:"))}`);
    // Only tlsCert and tlsKey set it: a "clientCert" written in the file is dropped.
    const clientCert = readClientCert(path, s);
    // Without a certificate the server answers 904, which reads like a wrong password.
    if (!clientCert && authMethod === "saslExternal") {
      throw new ConfigError(`${path}: "authMethod": "saslExternal" logs in with a client certificate: set "tlsCert" and "tlsKey" for ${s.host}`);
    }
    return { tlsFingerprint, tlsServerName, authMethod, clientCert };
  });
  const ids = servers.map((s, idx) => configEntryId(s) || `server-${idx + 1}`);
  checkUniqueIds(path, ids);
  return {
    ...settings,
    logs,
    ...(dcc ? { dcc } : {}),
    images,
    // The Client's to check (see readKeys in src/keyConfig.ts).
    keys: parsed.keys,
    servers: servers.map((s, idx) => {
      const { tlsFingerprint, tlsServerName, authMethod, clientCert } = checked[idx]!;
      return {
        id: ids[idx]!,
        name: s.name || s.id || s.host,
        via: s.via,
        host: s.host,
        ...resolvePort({ port: s.port, tls: s.tls }),
        nick: s.nick || defaultNick(),
        altNicks: readAltNicks(path, s.altNicks),
        regainNick: readRegainNick(path, s.regainNick),
        username: s.username,
        realname: s.realname,
        password: s.password,
        ...(s.passwordCommand ? { passwordCommand: s.passwordCommand } : {}),
        serverPassword: s.serverPassword,
        ...(s.serverPasswordCommand ? { serverPasswordCommand: s.serverPasswordCommand } : {}),
        // Only these keys: a spread would read every key, and the schema test counts reads.
        authMethod: authMethodOf({ authMethod, password: s.password, passwordCommand: s.passwordCommand }),
        allowPlaintextPassword: s.allowPlaintextPassword === true,
        ...readChannels(path, s.host, (s as { channels?: unknown }).channels),
        autoConnect: s.autoConnect ?? true,
        logExclude: s.logExclude,
        highlights: readHighlights(path, s.highlights),
        ignore: readIgnore(path, s.ignore),
        bridges: readBridges(path, s.bridges),
        proxy: readProxy(path, s.proxy, s.host),
        images: readServerImages(path, s.images, s.host),
        onConnect: readOnConnect(path, s.onConnect),
        ...(tlsFingerprint !== undefined ? { tlsFingerprint } : {}),
        ...(tlsServerName !== undefined ? { tlsServerName } : {}),
        ...(clientCert ? { clientCert } : {}),
      };
    }),
  };
}

/** A server the command line added, not in the config file. */
export interface AddedServer {
  id: string;
  nickGiven: boolean;
  /** An "irc://" URL with no --tls or --no-tls (see ConnectTarget.plainIfNew), and the port it named. */
  plainLink?: { port?: number };
  /** A link (honk ircs://host) added it, not --server: honk never remembers it (docs/adr/0006). */
  link: boolean;
  /** The nick came from inside the link (ircs://nick@host), not from --nick: honk does not save it. */
  linkNick?: boolean;
}

/**
 * The settings of a loaded config, the display keys too, which LoadedConfig keeps in
 * "display". /reload compares them with the ones honk runs with (changedSettings).
 */
export function settingsOf(config: LoadedConfig): SettingValues {
  const all: Partial<Record<string, unknown>> = { ...config, ...config.display };
  return Object.fromEntries(SETTING_KEYS.map((key) => [key, all[key]])) as SettingValues;
}

/** The config, with the defaults filled in for the keys the UI needs. */
export type LoadedConfig = Omit<AppConfig, keyof AppDisplay> & {
  /** The only way to read the display keys, so none is read without its default. */
  display: AppDisplay;
  images: ImageSettings;
  /**
   * The server that --server or a URL added, when the config file does not have it, and
   * whether the command line named its nick (see startServers).
   */
  addedServer?: AddedServer;
  /**
   * The channels of a URL on the command line, which a web page may have chosen: honk
   * opens their buffers but joins one only when you press Enter there. Their keys are for
   * this run only: never in a config (#319).
   */
  link?: { serverId: string; channels: string[]; keys?: Record<string, string> };
};

/** `argv` is the command line the client reads (runArgs in cli.ts), not process.argv. */
export function loadConfig(argv: string[]): LoadedConfig {
  const flags = parseArgs(argv);

  // 1. The file given with --config, else the one in your home folder. Never a file in
  // the current folder: one in a folder you cloned could take your place, and /save
  // would write your passwords into it.
  const named = typeof flags.config === "string";
  const file = named ? resolve(flags.config as string) : defaultConfigPath();
  const loaded = readConfigFile(file);
  // With --config, that file is the config file even before it exists.
  let config: AppConfig & Pick<LoadedConfig, "addedServer" | "link"> = loaded
    ? { ...loaded, path: file }
    : { servers: [], path: named ? file : undefined };

  // --theme nord, --no-mouse, --ascii (or --no-ascii to undo "ascii": true), --timestamps.
  config = { ...config, ...flagValues(argv) };
  config = { ...config, mouse: valueInEffect("mouse", config.mouse) };

  // 2. Allow quick CLI --server override/addition, or a URL: honk ircs://irc.libera.chat/#libera
  const url = argv.find(isIrcUrl);
  if (typeof flags.server === "string" && url !== undefined) {
    throw new ConfigError(`Give --server or a URL, not both: ${flags.server} and ${url}`);
  }
  const serverArg = typeof flags.server === "string" ? flags.server : url;
  if (serverArg !== undefined) {
    const target = parseConnectArgs([serverArg]);
    if (typeof target === "string") throw new ConfigError(target);
    const host = target.host;
    const tlsFlag = typeof flags.tls === "boolean" ? flags.tls : undefined;
    const portFlag = typeof flags.port === "string" ? Number(flags.port) : undefined;
    const { port, tls } = resolvePort({ ...target, port: target.port ?? portFlag, tls: tlsFlag ?? target.tls });
    const nickFlag = typeof flags.nick === "string" ? flags.nick : undefined;
    const password =
      typeof flags.password === "string" ? flags.password : undefined;
    const channelFlags = Array.isArray(flags.channel) ? flags.channel : typeof flags.channel === "string" ? [flags.channel] : [];
    const authMethod: AuthMethod | undefined =
      flags.sasl === true || password ? "sasl" : undefined;
    // What the command line names; the rest comes from a configured server, if any.
    const wanted: ConnectTarget = {
      host,
      ...((target.port ?? portFlag) !== undefined ? { port } : {}),
      ...((tlsFlag ?? target.tls) !== undefined ? { tls } : { plainIfNew: target.plainIfNew }),
      ...((nickFlag ?? target.nick) !== undefined ? { nick: nickFlag ?? target.nick } : {}),
      // Only the typed --channel flags join at once: the URL's channels wait (see `link`).
      channels: mergeChannels([], channelFlags),
    };

    const linkNick = nickFlag === undefined && target.nick !== undefined ? { linkNick: true } : {};
    const plainLink = target.plainIfNew && tlsFlag === undefined ? { plainLink: wanted.port !== undefined ? { port } : {} } : {};

    // A configured server with the same host keeps its id and settings (SASL, channels,
    // username...); the CLI flags only override what they set.
    const existing = serversFor(config.servers, wanted, (s) => s)[0];
    // Without a password, SASL PLAIN has nothing to send, and honk would connect without logging in.
    if (flags.sasl === true && !password && !existing?.password && !existing?.passwordCommand && existing?.authMethod !== "saslExternal") {
      throw new ConfigError("--sasl needs --password, unless the server in your config has a password, a passwordCommand, or uses saslExternal");
    }
    const merged: ServerConfig = existing
      ? {
          // A typed --password wins over a passwordCommand, which stays so /save
          // knows the file has one (see sessionLogin in manager.ts).
          ...existing,
          ...(wanted.port !== undefined ? { port } : {}),
          ...(wanted.tls !== undefined ? { tls } : {}),
          ...(wanted.nick ? { nick: wanted.nick } : {}),
          ...(password ? { password } : {}),
          // --sasl switches the server to "sasl", but keeps saslExternal and scram, also SASL logins.
          // --password alone keeps the configured method, and is "sasl" on a server without one.
          ...((flags.sasl === true ? !isSasl(existing.authMethod) : password && !existing.authMethod) ? { authMethod } : {}),
          channels: mergeChannels(existing.channels, wanted.channels),
          autoConnect: true,
        }
      : {
          // Another server on this host, with another port or TLS, keeps its id.
          id: newServerId(host, port, (id) => config.servers.some((s) => s.id === id)),
          name: host,
          host,
          port,
          tls,
          nick: wanted.nick ?? defaultNick(),
          password,
          authMethod,
          channels: wanted.channels,
          autoConnect: true,
        };

    config = {
      ...config,
      servers: [merged, ...config.servers.filter((s) => s !== existing)],
      // Not in the config file: honk remembers it after its first login, unless a link added it (docs/adr/0006).
      ...(existing ? {} : { addedServer: { id: merged.id, nickGiven: wanted.nick !== undefined, link: url !== undefined, ...linkNick, ...plainLink } }),
      ...(target.channels.length > 0
        ? { link: { serverId: merged.id, channels: target.channels, ...(target.keys ? { keys: target.keys } : {}) } }
        : {}),
    };
  }

  // After the command line, which can turn TLS off with --no-tls, or give the password.
  const where = config.path ? `${config.path}: ` : "";
  for (const s of config.servers) {
    if (s.clientCert && !resolvePort(s).tls) {
      throw new ConfigError(`${where}"tlsCert" needs TLS, but ${s.host} is set to plain text ("tls": false, port 6667, or --no-tls)`);
    }
    // Without a password, honk would connect without logging in, and say nothing.
    // saslExternal is the one method without a password: it needs tlsCert, checked above.
    if (s.authMethod && s.authMethod !== "saslExternal" && !s.password && !s.passwordCommand) {
      throw new ConfigError(
        `${where}server "${s.id}" uses authMethod "${s.authMethod}" but has no password. Add "password" or "passwordCommand" (or start honk with --server ${s.host} --password <password>), or remove "authMethod" to connect without logging in.`,
      );
    }
  }

  return {
    ...config,
    display: appDisplay(config),
    images: { ...DEFAULT_IMAGE_SETTINGS, ...config.images },
  };
}

/**
 * The servers of the config file at `path`, as a start with the command line `argv` reads
 * them: --server, --nick and --password still apply to their server. The server that
 * --server or a URL added, not in the file, is left out. Throws a ConfigError for a file
 * honk can't use, also a missing one, so /reload can say why and change nothing.
 */
export function readConfigServers(path: string, argv: readonly string[] = []): ServerConfig[] {
  return readReloadable(path, argv).servers;
}

/**
 * The config file at `path` as /reload reads it: the command line applied again, and
 * only the file's own servers, not the one the command line added. Throws a ConfigError.
 */
export function readReloadable(path: string, argv: readonly string[] = []): LoadedConfig {
  if (!existsSync(path)) throw new ConfigError(`${path} does not exist`);
  // The last --config wins: this file, also when honk started without the flag.
  const config = loadConfig([...argv, "--config", path]);
  return { ...config, servers: config.servers.filter((s) => s.id !== config.addedServer?.id) };
}

export function defaultConfigPath(): string {
  return join(homedir(), ".config", "honk", "config.json");
}

/**
 * The line honk shows in *status at start: which config file it read, or that there is
 * none. `path` is the config file, `read` whether it existed.
 *
 *   configNotice({ path: "/home/goose/.config/honk/config.json", read: true }, "/home/goose")
 *   -> "Read the config from ~/.config/honk/config.json."
 */
export function configNotice({ path, read }: { path: string; read: boolean }, home = homedir()): string {
  return read ? `Read the config from ${shownPath(path, home)}.` : `No config file at ${shownPath(path, home)}.`;
}

/**
 * The file to write for the config at `configPath`: the file a symlink points to (a
 * config kept in a dotfiles repository), so writing does not replace the link with a
 * plain file. Also for a link whose target does not exist yet.
 */
export function configFileTarget(configPath: string): string {
  if (existsSync(configPath)) return realpathSync(configPath);
  const stat = lstatSync(configPath, { throwIfNoEntry: false });
  return stat?.isSymbolicLink() ? resolve(dirname(configPath), readlinkSync(configPath)) : configPath;
}

/** The id the loader gives a config entry: its "id", else its "name", else its "host". */
export function configEntryId(s: { id?: unknown; name?: unknown; host?: unknown }): string {
  for (const v of [s.id, s.name, s.host]) if (typeof v === "string" && v !== "") return v;
  return "";
}

/** Why JSON.parse failed, without Bun's "JSON Parse error: " prefix. */
export function jsonErrorReason(err: unknown): string {
  return (err as Error).message.replace(/^JSON Parse error: /, "");
}

import { shownPath } from "./shownPath.ts";
import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { isIP } from "node:net";
import { homedir } from "node:os";
import { createSecureContext } from "node:tls";
import { dirname, join, resolve } from "node:path";
import { isIrcUrl, mergeChannels, parseConnectArgs, resolvePort, type ConnectTarget } from "./connectTarget.ts";
import { DEFAULT_LOG_SETTINGS, type LogSettings } from "./log/log.ts";
import { readKeys } from "./keyConfig.ts";
import {
  type AppConfig,
  type AppDisplay,
  AUTH_METHODS,
  type AuthMethod,
  CTCP_TIMES,
  DCC_PASSIVE,
  DENSITIES,
  type DccSettings,
  IMAGE_PREVIEW_MODES,
  IMAGE_PROTOCOLS,
  type ImagePreviewMode,
  type ImageSettings,
  JOIN_PART_MODES,
  type ServerConfig,
} from "./types.ts";
import { FINGERPRINT_EXAMPLE, parseFingerprint } from "./irc/protocol/certErrors.ts";
import { onConnectDelay } from "./irc/onConnectLine.ts";
import { onionProblem, parseProxyUrl } from "./irc/protocol/socks5.ts";
import { stsHost } from "./irc/protocol/sts.ts";
import { parseIgnoreList } from "./irc/ignore.ts";
import { writeFileAtomic } from "./writeFileAtomic.ts";
import { DEFAULT_DCC } from "./irc/dcc/settings.ts";
import { addressScope, unmapped } from "./net/addressScope.ts";

/** The nick column in the chat is never narrower than this. */
export const NICK_COL_MIN = 8;
/** The default for the "lagThreshold" config key: the status bar shows a lag above 1 s. */
export const DEFAULT_LAG_THRESHOLD = 1;
/** The default for the "pasteConfirmLines" config key: a paste of 6 lines or more asks first. */
export const DEFAULT_PASTE_CONFIRM_LINES = 5;
/** The default for the "nickColumnMax" config key. */
export const NICK_COL_MAX_DEFAULT = 16;
/** The largest value the "nickColumnMax" config key takes. */
export const NICK_COL_MAX_LIMIT = 32;

/** The AppDisplay of a config that sets none of its keys. */
export const DEFAULT_APP_DISPLAY: AppDisplay = {
  nickColumnMax: NICK_COL_MAX_DEFAULT,
  joinPart: "all",
  lagThreshold: DEFAULT_LAG_THRESHOLD,
  density: "auto",
  pasteConfirmLines: DEFAULT_PASTE_CONFIRM_LINES,
  colorNamesInText: true,
};

/**
 * The AppDisplay keys that `from` sets, and the defaults for the rest. Other fields of
 * `from` are left out, so it may be a whole config, or the state a hot reload keeps.
 */
export function appDisplay(from: Partial<AppDisplay>): AppDisplay {
  return {
    nickColumnMax: from.nickColumnMax ?? DEFAULT_APP_DISPLAY.nickColumnMax,
    joinPart: from.joinPart ?? DEFAULT_APP_DISPLAY.joinPart,
    lagThreshold: from.lagThreshold ?? DEFAULT_APP_DISPLAY.lagThreshold,
    density: from.density ?? DEFAULT_APP_DISPLAY.density,
    pasteConfirmLines: from.pasteConfirmLines ?? DEFAULT_APP_DISPLAY.pasteConfirmLines,
    colorNamesInText: from.colorNamesInText ?? DEFAULT_APP_DISPLAY.colorNamesInText,
  };
}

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

/** The flags that take no value: "--ascii ircs://host" leaves the URL as the server. */
const SWITCHES = new Set(["ascii", "mouse", "sasl", "tls", "demo", "help", "version"]);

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

/** A config file honk can't use. The message names the file and says what is wrong. */
export class ConfigError extends Error {}

export function isNameList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

/**
 * Throws a ConfigError unless `value` is a command as a list of words with a first
 * word, such as ["pass", "show", "libera"]: "passwordCommand" and "linkCommand".
 * `orFalse` is the end of the message for a key that also takes false.
 */
function checkCommand(path: string, key: string, example: string, value: unknown, orFalse = ""): void {
  if (!(isNameList(value) && value[0])) {
    throw new ConfigError(`${path}: "${key}" must be a command as a list of words, such as ${example}${orFalse}, not ${JSON.stringify(value)}`);
  }
}

/**
 * A "highlights" list, top level or of a server: words such as ["honk", "deploy failed"].
 * A blank word would match every space, so it is an error.
 */
function readHighlights(path: string, value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isNameList(value) || value.some((v) => v.trim() === "")) {
    throw new ConfigError(`${path}: "highlights" must be a list of words, such as ["honk", "deploy failed"], with no empty word`);
  }
  // " honk" would need a space before it, even at the start of a line.
  return value.map((v) => v.trim());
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
 * A "proxy" URL, at the top level or in a server (#377), checked: "socks5h://127.0.0.1:9050".
 * Kept as written; the manager reads it with parseProxyUrl.
 */
function readProxy(path: string, value: unknown, host?: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  const key = host === undefined ? '"proxy"' : `"proxy" of ${host}`;
  const example = 'such as "socks5h://127.0.0.1:9050"';
  if (typeof value !== "string") throw new ConfigError(`${path}: ${key} must be a URL, ${example}, not ${JSON.stringify(value)}`);
  const proxy = parseProxyUrl(value);
  if (typeof proxy === "string") throw new ConfigError(`${path}: ${key} ${proxy}, ${example}, not ${JSON.stringify(value)}`);
  return value;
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

/**
 * `value` when it is one of `values`, or undefined when the file leaves it out or writes
 * null. Any other value is a ConfigError that names `key` and the value. With
 * `nullIsLeftOut` false, null is an error too:
 *
 *   oneOf("honk.json", "joinPart", JOIN_PART_MODES, "some")
 *   // honk.json: "joinPart" must be one of "all", "smart", "none", not "some"
 */
function oneOf<T extends string>(
  path: string,
  key: string,
  values: readonly T[],
  value: unknown,
  nullIsLeftOut = true,
): T | undefined {
  if (value === undefined || (value === null && nullIsLeftOut)) return undefined;
  if (!values.includes(value as T)) {
    throw new ConfigError(
      `${path}: "${key}" must be one of ${values.map((v) => `"${v}"`).join(", ")}, not ${JSON.stringify(value)}`,
    );
  }
  return value as T;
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
    throw new ConfigError(`${path}: "${key}" needs TLS, but ${s.host ?? "this server"} is set to plain text ("tls": false or port 6667)`);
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
 * ConfigError that says what is wrong. It never changes `parsed`. configSchema.test.ts
 * records the keys it reads, to check that honk.schema.json has the same keys.
 */
export function readConfig(path: string, parsed: Partial<AppConfig>): AppConfig {
  const notifications = parsed.notifications ?? true;
  const theme = typeof parsed.theme === "string" ? parsed.theme : undefined;
  // JSON null counts as missing. loadConfig turns missing into true.
  const mouse = parsed.mouse ?? undefined;
  if (mouse !== undefined && typeof mouse !== "boolean") {
    throw new ConfigError(`${path}: "mouse" must be true or false, not ${JSON.stringify(mouse)}`);
  }
  const ascii = parsed.ascii ?? undefined;
  if (ascii !== undefined && typeof ascii !== "boolean") {
    throw new ConfigError(`${path}: "ascii" must be true or false, not ${JSON.stringify(ascii)}`);
  }
  const ctcpReplies = parsed.ctcpReplies ?? undefined;
  if (ctcpReplies !== undefined && typeof ctcpReplies !== "boolean") {
    throw new ConfigError(`${path}: "ctcpReplies" must be true or false, not ${JSON.stringify(ctcpReplies)}`);
  }
  const countBotUnread = parsed.countBotUnread ?? undefined;
  if (countBotUnread !== undefined && typeof countBotUnread !== "boolean") {
    throw new ConfigError(`${path}: "countBotUnread" must be true or false, not ${JSON.stringify(countBotUnread)}`);
  }
  const title = parsed.title ?? undefined;
  if (title !== undefined && typeof title !== "boolean") {
    throw new ConfigError(`${path}: "title" must be true or false, not ${JSON.stringify(title)}`);
  }
  const programStatus = parsed.programStatus ?? undefined;
  if (programStatus !== undefined && typeof programStatus !== "boolean") {
    throw new ConfigError(`${path}: "programStatus" must be true or false, not ${JSON.stringify(programStatus)}`);
  }
  const bell = parsed.bell ?? undefined;
  if (bell !== undefined && typeof bell !== "boolean") {
    throw new ConfigError(`${path}: "bell" must be true or false, not ${JSON.stringify(bell)}`);
  }
  const ctcpTime = oneOf(path, "ctcpTime", CTCP_TIMES, parsed.ctcpTime);
  const linkCommand = parsed.linkCommand ?? undefined;
  if (linkCommand !== undefined && linkCommand !== false) {
    checkCommand(path, "linkCommand", '["/usr/bin/open", "-a", "Safari"]', linkCommand, ", or false");
  }
  const sendTyping = parsed.sendTyping ?? undefined;
  if (sendTyping !== undefined && typeof sendTyping !== "boolean") {
    throw new ConfigError(`${path}: "sendTyping" must be true or false, not ${JSON.stringify(sendTyping)}`);
  }
  const timestamps = parsed.timestamps ?? undefined;
  if (timestamps !== undefined && typeof timestamps !== "string") {
    throw new ConfigError(
      `${path}: "timestamps" must be a format such as "HH:mm", not ${JSON.stringify(timestamps)}`,
    );
  }
  const nickColumnMax = parsed.nickColumnMax ?? undefined;
  if (
    nickColumnMax !== undefined &&
    (typeof nickColumnMax !== "number" ||
      !Number.isInteger(nickColumnMax) ||
      nickColumnMax < NICK_COL_MIN ||
      nickColumnMax > NICK_COL_MAX_LIMIT)
  ) {
    throw new ConfigError(
      `${path}: "nickColumnMax" must be a whole number from ${NICK_COL_MIN} to ${NICK_COL_MAX_LIMIT}, not ${JSON.stringify(nickColumnMax)}`,
    );
  }
  const pasteConfirmLines = parsed.pasteConfirmLines ?? undefined;
  if (
    pasteConfirmLines !== undefined &&
    (typeof pasteConfirmLines !== "number" || !Number.isInteger(pasteConfirmLines) || pasteConfirmLines < 0)
  ) {
    throw new ConfigError(
      `${path}: "pasteConfirmLines" must be a whole number from 0 up (0: never ask), not ${JSON.stringify(pasteConfirmLines)}`,
    );
  }
  const colorNamesInText = parsed.colorNamesInText ?? undefined;
  if (colorNamesInText !== undefined && typeof colorNamesInText !== "boolean") {
    throw new ConfigError(`${path}: "colorNamesInText" must be true or false, not ${JSON.stringify(colorNamesInText)}`);
  }
  const joinPart = oneOf(path, "joinPart", JOIN_PART_MODES, parsed.joinPart);
  const density = oneOf(path, "density", DENSITIES, parsed.density);
  const lagThreshold = parsed.lagThreshold ?? undefined;
  if (lagThreshold !== undefined && lagThreshold !== false && !(typeof lagThreshold === "number" && lagThreshold >= 0)) {
    throw new ConfigError(
      `${path}: "lagThreshold" must be a number of seconds, such as 1, or false, not ${JSON.stringify(lagThreshold)}`,
    );
  }
  const servers = Array.isArray(parsed.servers) ? parsed.servers : [];
  const logs = readLogSettings(path, parsed.logs);
  const highlights = readHighlights(path, parsed.highlights);
  const dcc = readDccSettings(path, parsed.dcc);
  const images = readImageSettings(path, parsed.images);
  const keys = readKeys(path, parsed.keys);
  const proxy = readProxy(path, parsed.proxy);
  // The values of each server that need more than a type check, in their checked form.
  // `parsed` itself is never changed.
  const checked = servers.map((s) => {
    if (s.logExclude !== undefined && !isNameList(s.logExclude)) {
      throw new ConfigError(`${path}: "logExclude" must be a list of names, such as ["#secret"]`);
    }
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
        throw new ConfigError(`${path}: ${s.host ?? "a server"} has both "${key}" and "${command}": keep one`);
      }
    }
    const via = s.proxy ?? proxy;
    const parsedVia = typeof via === "string" ? parseProxyUrl(via) : undefined;
    const onion = typeof parsedVia === "object" && typeof s.host === "string" ? onionProblem(parsedVia, s.host) : undefined;
    if (onion) throw new ConfigError(`${path}: ${onion}, such as ${JSON.stringify(String(via).replace(/^socks5:/i, "socks5h:"))}`);
    // Only tlsCert and tlsKey set it: a "clientCert" written in the file is dropped.
    const clientCert = readClientCert(path, s);
    // Without a certificate the server answers 904, which reads like a wrong password.
    if (!clientCert && authMethod === "saslExternal") {
      throw new ConfigError(`${path}: "authMethod": "saslExternal" logs in with a client certificate: set "tlsCert" and "tlsKey" for ${s.host ?? "this server"}`);
    }
    return { tlsFingerprint, tlsServerName, authMethod, clientCert };
  });
  return {
    notifications,
    theme,
    mouse,
    ascii,
    ctcpReplies,
    countBotUnread,
    title,
    programStatus,
    bell,
    ctcpTime,
    linkCommand,
    sendTyping,
    timestamps,
    nickColumnMax,
    pasteConfirmLines,
    colorNamesInText,
    joinPart,
    density,
    lagThreshold,
    logs,
    highlights,
    ...(dcc ? { dcc } : {}),
    ...(proxy ? { proxy } : {}),
    images,
    keys,
    servers: servers.map((s, idx) => {
      const { tlsFingerprint, tlsServerName, authMethod, clientCert } = checked[idx]!;
      return {
        id: configEntryId(s) || `server-${idx + 1}`,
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
        channels: s.channels ?? [],
        autoConnect: s.autoConnect ?? true,
        logExclude: s.logExclude,
        highlights: readHighlights(path, s.highlights),
        ignore: readIgnore(path, s.ignore),
        proxy: readProxy(path, s.proxy, s.host ?? "this server"),
        images: readServerImages(path, s.images, s.host ?? "this server"),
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

  if (typeof flags.theme === "string") config = { ...config, theme: flags.theme };
  const mouse = typeof flags.mouse === "boolean" ? flags.mouse : (config.mouse ?? true);
  config = { ...config, mouse };
  // --ascii, or --no-ascii to undo "ascii": true for one run.
  if (typeof flags.ascii === "boolean") config = { ...config, ascii: flags.ascii };
  if (typeof flags.timestamps === "string") config = { ...config, timestamps: flags.timestamps };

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
 * Returns the config file text with "theme" set to `id`. It edits the text
 * instead of writing the parsed object back, so the user's spacing and key
 * order stay as they were. Throws if the text is not a JSON object, so a
 * broken file is never overwritten.
 */
export function setThemeInConfigText(text: string, id: string): string {
  const value = JSON.stringify(id);
  const withTheme = (next: string | undefined) => {
    if (next === undefined) return undefined;
    try {
      return (JSON.parse(next) as { theme?: unknown }).theme === id ? next : undefined;
    } catch {
      return undefined;
    }
  };

  // Replace the value of an existing "theme" key. If that key was a nested
  // one, the result has no top-level theme and the next step adds one.
  const existing = /("theme"\s*:\s*)"(?:[^"\\]|\\.)*"/;
  const replaced = existing.test(text)
    ? text.replace(existing, (_, key: string) => `${key}${value}`)
    : undefined;

  // Add "theme" as the first key, indented like the line after "{".
  const open = text.indexOf("{");
  let added: string | undefined;
  if (open !== -1) {
    const rest = text.slice(open + 1);
    const indent = /^[^\S\n]*\n([^\S\n]*)\S/.exec(rest)?.[1] ?? "  ";
    added = rest.trimStart().startsWith("}")
      ? `${text.slice(0, open)}{ "theme": ${value} }${rest.replace(/^\s*\}/, "")}`
      : `${text.slice(0, open + 1)}\n${indent}"theme": ${value},${rest}`;
  }

  const result = withTheme(replaced) ?? withTheme(added);
  if (result === undefined) throw new Error("the config file is not a JSON object");
  return result;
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

/**
 * Saves the theme in the config file at `path`, or creates the file with only
 * the theme. Writes a temporary file first, so a crash never leaves half a file.
 */
export function saveThemeSetting(configPath: string, id: string): void {
  const path = configFileTarget(configPath);
  const text = existsSync(path)
    ? setThemeInConfigText(readFileSync(path, "utf-8"), id)
    : `${JSON.stringify({ theme: id }, null, 2)}\n`;
  writeFileAtomic(path, text);
}

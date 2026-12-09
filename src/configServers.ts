/**
 * /save: copies a server into the "servers" array of the config file (docs/adr/0006).
 *
 * honk edits the text, as it does for a setting (see setSettingInText), so the
 * spacing and key order you wrote stay as they were. It parses the result before it
 * writes it, so a broken file is never overwritten:
 *
 *   { "theme": "nord", "servers": [ { "id": "libera", "host": "irc.libera.chat" } ] }
 *     -> /save on ircs.overthewire.org ->
 *   { "theme": "nord", "servers": [ { "id": "libera", "host": "irc.libera.chat" },
 *     { "id": "ircs.overthewire.org", "host": "ircs.overthewire.org", "nick": "goose" } ] }
 */
import { existsSync, readFileSync } from "node:fs";
import { authMethodOf, configEntryId, configFileTarget, jsonErrorReason, matchesHost } from "./config.ts";
import { resolvePort } from "./connectTarget.ts";
import { parseFingerprint } from "./irc/protocol/certErrors.ts";
import type { AuthMethod } from "./irc/protocol/sasl.ts";
import { isRecord } from "./state.ts";
import { writeFileAtomic } from "./writeFileAtomic.ts";

/**
 * A server as /save writes it: only what differs from the defaults, and the login honk
 * uses on it, if it has one (#413).
 */
export interface SavedServer {
  id: string;
  /** The Network's name, such as "OverTheWire", shown before the server says it. */
  name?: string;
  host: string;
  port?: number;
  tls?: boolean;
  nick: string;
  username?: string;
  password?: string;
  authMethod?: AuthMethod;
  /** The channels, each with its settings: {"#honk": {}, "#locked": {"key": "sekrit"}}. */
  channels?: Record<string, { key?: string }>;
  tlsFingerprint?: string;
  tlsServerName?: string;
  /** The ignore list set with /ignore (#361). */
  ignore?: string[];
  /** The Bridge bots set with the nick menu (#769). */
  bridges?: string[];
}

/**
 * The entry for a server: no port when it is TLS on 6697, the default, and "tls" only
 * when the port's rule would say otherwise (TLS on every port but 6667). A password
 * comes with its "authMethod", so the entry says how honk logs in:
 *
 *   { "id": "lab", "host": "lab.example", "nick": "goose", "username": "goose",
 *     "password": "correct-horse", "authMethod": "sasl" }
 *
 * "username" is kept even when it is the nick: it names the account, so the login still
 * works after you change "nick".
 */
export function savedServer(s: {
  id: string;
  name: string;
  host: string;
  port: number;
  tls: boolean;
  nick: string;
  username?: string;
  password?: string;
  authMethod?: AuthMethod;
  channels: readonly string[];
  /** The keys of `channels` that have one. */
  channelKeys?: Readonly<Record<string, string>>;
  /** A pin set with /trust or /connect -fingerprint (#180). */
  tlsFingerprint?: string;
  /** The name for SNI and the certificate check, from the config (#489). */
  tlsServerName?: string;
  ignore?: readonly string[];
  bridges?: readonly string[];
}): SavedServer {
  const port = s.tls && s.port === resolvePort({}).port ? undefined : s.port;
  return {
    id: s.id,
    ...(s.name !== s.host ? { name: s.name } : {}),
    host: s.host,
    ...(port !== undefined ? { port } : {}),
    ...(s.tls !== resolvePort({ port }).tls ? { tls: s.tls } : {}),
    nick: s.nick,
    ...(s.username !== undefined ? { username: s.username } : {}),
    ...(s.password ? { password: s.password } : {}),
    ...(s.password && s.authMethod ? { authMethod: s.authMethod } : {}),
    ...(s.channels.length > 0 ? { channels: Object.fromEntries(s.channels.map((c) => [c, channelSettings(s.channelKeys?.[c])])) } : {}),
    ...(s.tlsFingerprint ? { tlsFingerprint: s.tlsFingerprint } : {}),
    // Without TLS the config refuses it (config.ts).
    ...(s.tlsServerName && s.tls ? { tlsServerName: s.tlsServerName } : {}),
    ...(s.ignore?.length ? { ignore: [...s.ignore] } : {}),
    ...(s.bridges?.length ? { bridges: [...s.bridges] } : {}),
  };
}

/** One line of JSON with spaces, as people write it: { "id": "x", "channels": ["#a", "#b"] }. */
export function entryText(entry: SavedServer): string {
  const members = Object.entries(entry).map(([k, v]) =>
    k === "channels" ? `"channels": ${channelsText(v as Record<string, { key?: string }>)}` : memberText(k, v),
  );
  return `{ ${members.join(", ")} }`;
}

/** One key and its value, with spaces: "channels": ["#a", "#b"]. */
export function memberText(key: string, value: unknown): string {
  return `${JSON.stringify(key)}: ${valueText(value)}`;
}

/** A channel's settings in the config: {} or {"key": "sekrit"}. */
function channelSettings(key: string | undefined): { key?: string } {
  return key === undefined ? {} : { key };
}

/** A value on one line, with spaces: ["#a", "#b"]. */
export function valueText(value: unknown): string {
  return Array.isArray(value) ? `[${value.map((x) => JSON.stringify(x)).join(", ")}]` : JSON.stringify(value);
}

/** The "channels" of an entry, on one line with spaces: { "#a": {}, "#b": { "key": "k" } }. */
function channelsText(channels: Record<string, { key?: string }>): string {
  const member = ([name, c]: [string, { key?: string }]) =>
    `${JSON.stringify(name)}: ${c.key === undefined ? "{}" : `{ "key": ${JSON.stringify(c.key)} }`}`;
  return `{ ${Object.entries(channels).map(member).join(", ")} }`;
}

/**
 * What /save did: added the server, updated the entry with its host and port, found
 * that entry already up to date, found another server with the same id, or found
 * several entries with its host and port and none with its id.
 */
export type SaveResult = "saved" | "updated" | "up-to-date" | "same-id" | "several";

/**
 * What /save did, and `passwordLeftOut` when the entry reads its password with
 * "passwordCommand", so the login from a command in this run was not written (#429).
 */
export interface SaveOutcome {
  result: SaveResult;
  passwordLeftOut?: true;
}

/** Whether a config entry is the server of `entry`: the same host and port. */
function isSameHost(entry: SavedServer): (s: Record<string, unknown>) => boolean {
  const port = entry.port ?? resolvePort({ tls: entry.tls }).port;
  return (s) => typeof s.host === "string" && matchesHost({ host: s.host, port: portOf(s) }, entry.host, port);
}

/**
 * Whether the config's "servers" already has this server: "same-host", with that entry,
 * for the same host and port, "same-id" for the same id, by the loader's rule (see
 * configEntryId). Two entries may share a host and port, with two accounts: then only
 * the one with this server's id is it, and with none, "several", so /save never writes
 * one account's login into another's entry.
 */
export function existingServer(
  servers: readonly unknown[],
  entry: SavedServer,
): { found: "same-host"; file: Record<string, unknown> } | { found: "same-id" | "several" } | undefined {
  const others = servers.filter(isRecord);
  const sameHost = others.filter(isSameHost(entry));
  const file = sameHost.length === 1 ? sameHost[0] : sameHost.find((s) => configEntryId(s) === entry.id);
  if (file) return { found: "same-host", file };
  if (sameHost.length > 1) return { found: "several" };
  if (others.some((s) => configEntryId(s) === entry.id)) return { found: "same-id" };
  return undefined;
}

/**
 * What a command changed on a server, which /save then writes in an entry the file
 * already has: "login" after /register or /verify in this run, "pin" after /trust or
 * /connect -fingerprint (or a pin a remembered server keeps in state.json).
 */
export interface ChangedThisRun {
  login?: boolean;
  pin?: boolean;
}

/**
 * The keys /save writes in an entry the file already has: only the login and the pin,
 * and only those a command changed in this run (see ChangedThisRun). The login honk
 * loaded at start may be old: you may have changed the file since, and that stays. The
 * rest, such as "nick", stays as you wrote it too: the nick honk runs with may be a
 * fallback such as "goose_". A key honk has no value for is left out, so the file
 * keeps its own. So is a value the file already says in its own words: no
 * "authMethod" is "sasl" next to a password, and a pin may be written in lower case or
 * without colons.
 *
 *   file { "id": "lab", "host": "lab.example", "nick": "goose" }
 *   honk { ..., "nick": "goose_", "username": "goose", "password": "pw", "authMethod": "sasl" }
 *     -> after /register: { "username": "goose", "password": "pw" }
 *     -> without:         {}
 */
export function loginKeys(file: Record<string, unknown>, entry: SavedServer, changed: ChangedThisRun): Record<string, unknown> {
  const password = entry.password ?? (typeof file.password === "string" ? file.password : undefined);
  const sameMethod = file.authMethod === undefined && authMethodOf({ password }) === entry.authMethod;
  const samePin = parseFingerprint(file.tlsFingerprint) === entry.tlsFingerprint;
  const values: Record<string, unknown> = {};
  if (changed.login) {
    values.username = entry.username;
    // An entry that reads its password with a command gets no password next to it (#429).
    if (file.passwordCommand === undefined) values.password = entry.password;
    if (!sameMethod) values.authMethod = entry.authMethod;
  }
  if (changed.pin && !samePin) values.tlsFingerprint = entry.tlsFingerprint;
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined));
}

/**
 * The parsed config text, and its "servers". Throws if the text is not a JSON object, or
 * its "servers" is not a list.
 */
function parseConfigText(text: string): { servers: unknown[] | undefined } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`it is not valid JSON: ${jsonErrorReason(err)}`);
  }
  if (!isRecord(parsed)) throw new Error("the config file is not a JSON object");
  const servers = parsed.servers;
  if (servers !== undefined && !Array.isArray(servers)) throw new Error('"servers" in the config file is not a list');
  return { servers };
}

/**
 * The config text with `entry` added at the end of its "servers" array, or a new
 * "servers" key; an empty text becomes a config with only this server. The new lines end
 * like the file's: "\r\n" in a file that uses it. Throws if the text is not a JSON
 * object, or its "servers" is not a list.
 */
export function addServerToConfigText(text: string, entry: SavedServer): string {
  const source = text.trim() === "" ? "{}\n" : text;
  const { servers } = parseConfigText(source);
  const added = servers === undefined ? addServersKey(source, entry) : appendToServers(source, entry);
  // The parts honk added use "\n"; a CRLF file gets "\r\n" in them too.
  const result = source.includes("\r\n") ? added.replace(/\r?\n/g, "\r\n") : added;
  const check: unknown = JSON.parse(result);
  const last = isRecord(check) && Array.isArray(check.servers) ? check.servers.at(-1) : undefined;
  if (JSON.stringify(last) !== JSON.stringify(entry)) throw new Error("honk could not find where to add the server");
  return result;
}

/** The port a config entry means, by the same rule as the config loader. */
function portOf(s: Record<string, unknown>): number {
  const port = typeof s.port === "number" ? s.port : undefined;
  const tls = typeof s.tls === "boolean" ? s.tls : undefined;
  return resolvePort({ port, tls }).port;
}

/** Adds "servers" as the first key, indented like the line after "{". */
function addServersKey(text: string, entry: SavedServer): string {
  const open = text.indexOf("{");
  const rest = text.slice(open + 1);
  const indent = /^[^\S\n]*\n([^\S\n]*)\S/.exec(rest)?.[1] ?? "  ";
  const list = `"servers": [\n${indent}${indent}${entryText(entry)}\n${indent}]`;
  return rest.trimStart().startsWith("}")
    ? `${text.slice(0, open)}{\n${indent}${list}\n}${rest.replace(/^\s*\}/, "")}`
    : `${text.slice(0, open + 1)}\n${indent}${list},${rest}`;
}

/** Adds the entry after the last item of the top-level "servers" array. */
function appendToServers(text: string, entry: SavedServer): string {
  // JSON.parse keeps the last of two "servers" keys, so that is the one to add to.
  const list = jsonSpans(text).members!.findLast((m) => m.key === "servers")!.value;
  const open = list.start;
  const close = list.end - 1;
  const inside = text.slice(open + 1, close);
  const lineStart = text.lastIndexOf("\n", open) + 1;
  const outer = /^[^\S\n]*/.exec(text.slice(lineStart))?.[0] ?? "";
  const nested = `${outer}  `;
  if (inside.trim() === "") return `${text.slice(0, open + 1)}\n${nested}${entryText(entry)}\n${outer}${text.slice(close)}`;
  // After the last item, on its own line, indented like that item's line.
  const end = open + 1 + inside.trimEnd().length;
  const itemLine = text.lastIndexOf("\n", end - 1) + 1;
  const sameLine = itemLine <= open;
  const item = sameLine ? nested : (/^[^\S\n]*/.exec(text.slice(itemLine))?.[0] ?? nested);
  return `${text.slice(0, end)},\n${item}${entryText(entry)}${sameLine ? `\n${outer}` : ""}${text.slice(end)}`;
}

/**
 * Adds `entry` to the config file at `configPath`, or creates the file. When the file
 * has the server already (the same host and port), it updates the login and pin that
 * `changed` names in that entry instead (see loginKeys), and writes nothing when they
 * are up to date. It reads the
 * file now, not the copy honk read at start, so edits made while honk runs are kept.
 * It follows a symlink and writes a temporary file first, as saveSettingInFile does.
 * When the entry holds a password, the file becomes 0600: only you can read it.
 */
export function saveServerToConfig(configPath: string, entry: SavedServer, changed: ChangedThisRun): SaveOutcome {
  const path = configFileTarget(configPath);
  const before = existsSync(path) ? readFileSync(path, "utf-8") : "";
  if (before.trim() !== "") {
    const existing = existingServer(parseConfigText(before).servers ?? [], entry);
    if (existing?.found === "same-id" || existing?.found === "several") return { result: existing.found };
    if (existing?.found === "same-host") {
      // The entry existingServer found: the first with its host, port and id.
      const id = configEntryId(existing.file);
      const sameHost = isSameHost(entry);
      const leftOut = changed.login && existing.file.passwordCommand !== undefined ? { passwordLeftOut: true as const } : {};
      const keys = loginKeys(existing.file, entry, changed);
      const after = setKeysInConfigText(before, (s) => sameHost(s) && configEntryId(s) === id, keys);
      if (after === before) return { result: "up-to-date", ...leftOut };
      writeFileAtomic(path, after!, { secret: keys.password !== undefined });
      return { result: "updated", ...leftOut };
    }
  }
  // A password or a channel key: only you may read the file.
  const secret = entry.password !== undefined || Object.values(entry.channels ?? {}).some((c) => c.key !== undefined);
  writeFileAtomic(path, addServerToConfigText(before, entry), { secret });
  return { result: "saved" };
}

/** Where a JSON value is in the text: [start, end). An object's members, an array's items. */
export interface JsonSpan {
  start: number;
  end: number;
  /** `keyStart`: where the member's quoted key starts. */
  members?: { key: string; keyStart: number; value: JsonSpan }[];
  items?: JsonSpan[];
}

/** The spans of the JSON value in `text`, which must be valid JSON. */
export function jsonSpans(text: string): JsonSpan {
  let i = 0;
  const space = () => {
    while (/\s/.test(text[i] ?? "")) i++;
  };
  const string = () => {
    const start = i;
    i++;
    while (text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
    i++;
    return JSON.parse(text.slice(start, i)) as string;
  };
  const value = (): JsonSpan => {
    space();
    const start = i;
    const c = text[i];
    if (c === "{" || c === "[") {
      i++;
      const members: { key: string; keyStart: number; value: JsonSpan }[] = [];
      const items: JsonSpan[] = [];
      space();
      while (text[i] !== "}" && text[i] !== "]") {
        if (c === "{") {
          space();
          const keyStart = i;
          const key = string();
          space();
          i++; // ":"
          members.push({ key, keyStart, value: value() });
        } else {
          items.push(value());
        }
        space();
        if (text[i] === ",") i++;
        space();
      }
      i++;
      return c === "{" ? { start, end: i, members } : { start, end: i, items };
    }
    if (c === '"') string();
    else while (i < text.length && !/[\s,\]}]/.test(text[i]!)) i++;
    return { start, end: i };
  };
  return value();
}

/**
 * The config text with `values` set in the first entry of its "servers" that `match`
 * picks, or undefined when there is none. It edits the text, as /save does, so the rest
 * stays byte for byte as you wrote it: a key the entry has gets the new value in place,
 * and a new key goes after the entry's last key, on its own line in an entry that has
 * one key per line. A key whose value is already the same is not touched, so with
 * nothing to change the text comes back as it was:
 *
 *   { "id": "lab", "host": "127.0.0.1", "password": "old" }
 *     -> { username: "goose", password: "new" } ->
 *   { "id": "lab", "host": "127.0.0.1", "password": "new", "username": "goose" }
 *
 * Throws if the text is not a JSON object, or its "servers" is not a list, or the edit
 * would change anything else.
 */
export function setKeysInConfigText(
  text: string,
  match: (entry: Record<string, unknown>) => boolean,
  values: Readonly<Record<string, unknown>>,
): string | undefined {
  const { servers } = parseConfigText(text);
  const index = (servers ?? []).findIndex((s) => isRecord(s) && match(s));
  if (index === -1) return undefined;
  const current = servers![index] as Record<string, unknown>;
  const changed = Object.entries(values).filter(([k, v]) => JSON.stringify(current[k]) !== JSON.stringify(v));
  if (changed.length === 0) return text;
  const entry = jsonSpans(text).members?.findLast((m) => m.key === "servers")?.value.items?.[index];
  if (!entry?.members) return undefined;

  const edits: { start: number; end: number; text: string }[] = [];
  const added: string[] = [];
  for (const [key, v] of changed) {
    // JSON.parse keeps the last of two same keys, so that is the one to change.
    const existing = entry.members.findLast((m) => m.key === key);
    if (existing) edits.push({ start: existing.value.start, end: existing.value.end, text: valueText(v) });
    else added.push(memberText(key, v));
  }
  const last = entry.members.at(-1);
  if (added.length > 0) {
    if (!last) {
      edits.push({ start: entry.start, end: entry.end, text: `{ ${added.join(", ")} }` });
    } else {
      // One key per line: the new ones go on their own lines, indented like the last.
      const lineStart = text.lastIndexOf("\n", last.value.start) + 1;
      const ownLine = lineStart > entry.start;
      const indent = /^[^\S\n]*/.exec(text.slice(lineStart))?.[0] ?? "";
      const newline = text.includes("\r\n") ? "\r\n" : "\n";
      const before = ownLine ? `,${newline}${indent}` : ", ";
      edits.push({ start: last.value.end, end: last.value.end, text: added.map((m) => before + m).join("") });
    }
  }
  // From the end, so each edit's place is still right.
  let result = text;
  for (const e of edits.sort((a, b) => b.start - a.start)) result = result.slice(0, e.start) + e.text + result.slice(e.end);

  // The same config with only these keys changed, or honk changed something else.
  const expected = JSON.parse(text) as { servers: Record<string, unknown>[] };
  Object.assign(expected.servers[index]!, Object.fromEntries(changed));
  if (JSON.stringify(JSON.parse(result)) !== JSON.stringify(expected)) {
    throw new Error(`honk could not find where to write ${changed.map(([k]) => JSON.stringify(k)).join(", ")}`);
  }
  return result;
}

/**
 * The config text with the "ignore" of server `serverId` set to `list` (#361), or
 * undefined when its "servers" has no entry with that id (see configEntryId):
 *
 *   { "id": "lab", "host": "127.0.0.1" }  -> { "id": "lab", "host": "127.0.0.1", "ignore": ["spambot"] }
 *
 * Throws if the text is not a JSON object, or its "servers" is not a list.
 */
export function setIgnoreInConfigText(text: string, serverId: string, list: readonly string[]): string | undefined {
  return setKeysInConfigText(text, (s) => configEntryId(s) === serverId, { ignore: [...list] });
}

/**
 * Writes a list key of server `serverId` in the config file: its "ignore" (#361) or its
 * "bridges" (#769). It reads the file now, as saveServerToConfig does. False when the
 * file has no entry for that server.
 */
export function saveListToConfig(
  configPath: string,
  serverId: string,
  key: { ignore: readonly string[] } | { bridges: readonly string[] },
): boolean {
  const path = configFileTarget(configPath);
  if (!existsSync(path)) return false;
  const text = setKeysInConfigText(readFileSync(path, "utf-8"), (s) => configEntryId(s) === serverId, key);
  if (text === undefined) return false;
  writeFileAtomic(path, text);
  return true;
}

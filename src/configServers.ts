/**
 * /save: copies a server into the "servers" array of the config file (docs/adr/0006).
 *
 * honk edits the text, as it does for the theme (see setThemeInConfigText), so the
 * spacing and key order you wrote stay as they were. It parses the result before it
 * writes it, so a broken file is never overwritten:
 *
 *   { "theme": "nord", "servers": [ { "id": "libera", "host": "irc.libera.chat" } ] }
 *     -> /save on ircs.overthewire.org ->
 *   { "theme": "nord", "servers": [ { "id": "libera", "host": "irc.libera.chat" },
 *     { "id": "ircs.overthewire.org", "host": "ircs.overthewire.org", "nick": "goose" } ] }
 */
import { existsSync, readFileSync } from "node:fs";
import { configEntryId, configFileTarget, jsonErrorReason, matchesHost } from "./config.ts";
import { resolvePort } from "./connectTarget.ts";
import type { AuthMethod } from "./types.ts";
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
  channels?: string[];
  tlsFingerprint?: string;
  /** The ignore list set with /ignore (#361). */
  ignore?: string[];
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
  /** A pin set with /trust or /connect -fingerprint (#180). */
  tlsFingerprint?: string;
  ignore?: readonly string[];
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
    ...(s.channels.length > 0 ? { channels: [...s.channels] } : {}),
    ...(s.tlsFingerprint ? { tlsFingerprint: s.tlsFingerprint } : {}),
    ...(s.ignore?.length ? { ignore: [...s.ignore] } : {}),
  };
}

/** One line of JSON with spaces, as people write it: { "id": "x", "channels": ["#a", "#b"] }. */
export function entryText(entry: SavedServer): string {
  const value = (v: unknown) => (Array.isArray(v) ? `[${v.map((x) => JSON.stringify(x)).join(", ")}]` : JSON.stringify(v));
  return `{ ${Object.entries(entry).map(([k, v]) => `${JSON.stringify(k)}: ${value(v)}`).join(", ")} }`;
}

/** What /save did: wrote the server, or found one with the same host and port, or the same id. */
export type SaveResult = "saved" | "same-host" | "same-id";

/**
 * Whether the config's "servers" already has this server: "same-host" for the same host
 * and port, "same-id" for the same id, by the loader's rule (see configEntryId).
 */
export function existingServer(servers: readonly unknown[], entry: SavedServer): "same-host" | "same-id" | undefined {
  const port = entry.port ?? resolvePort({ tls: entry.tls }).port;
  const others = servers.filter(isRecord);
  if (others.some((s) => typeof s.host === "string" && matchesHost({ host: s.host, port: portOf(s) }, entry.host, port))) {
    return "same-host";
  }
  if (others.some((s) => configEntryId(s) === entry.id)) return "same-id";
  return undefined;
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
  const { open, close } = serversArray(text);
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
 * Where the top-level "servers" array starts ("[") and ends ("]"). It reads the text
 * as JSON tokens, so a "]" or a "servers" inside a string does not count.
 */
function serversArray(text: string): { open: number; close: number } {
  let depth = 0;
  let lastString = "";
  let keyIsServers = false;
  let open = -1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      lastString = text.slice(i, j + 1);
      i = j;
      continue;
    }
    if (c === ":") keyIsServers = depth === 1 && lastString === '"servers"';
    else if (c === "{" || c === "[") {
      if (c === "[" && keyIsServers && open === -1) open = i;
      depth++;
      keyIsServers = false;
    } else if (c === "}" || c === "]") {
      depth--;
      if (c === "]" && open !== -1 && depth === 1) return { open, close: i };
    }
  }
  throw new Error('honk could not find "servers" in the config file');
}

/**
 * Adds `entry` to the config file at `configPath`, or creates the file. It reads the
 * file now, not the copy honk read at start, so edits made while honk runs are kept.
 * It follows a symlink and writes a temporary file first, as saveThemeSetting does.
 * When the entry holds a password, the file becomes 0600: only you can read it.
 */
export function saveServerToConfig(configPath: string, entry: SavedServer): SaveResult {
  const path = configFileTarget(configPath);
  const before = existsSync(path) ? readFileSync(path, "utf-8") : "";
  if (before.trim() !== "") {
    const found = existingServer(parseConfigText(before).servers ?? [], entry);
    if (found) return found;
  }
  writeFileAtomic(path, addServerToConfigText(before, entry), { secret: entry.password !== undefined });
  return "saved";
}

/** Where a JSON value is in the text: [start, end). An object's members, an array's items. */
interface JsonSpan {
  start: number;
  end: number;
  members?: { key: string; value: JsonSpan }[];
  items?: JsonSpan[];
}

/** The spans of the JSON value in `text`, which must be valid JSON. */
function jsonSpans(text: string): JsonSpan {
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
      const members: { key: string; value: JsonSpan }[] = [];
      const items: JsonSpan[] = [];
      space();
      while (text[i] !== "}" && text[i] !== "]") {
        if (c === "{") {
          space();
          const key = string();
          space();
          i++; // ":"
          members.push({ key, value: value() });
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
 * The config text with the "ignore" of server `serverId` set to `list` (#361), or
 * undefined when its "servers" has no entry with that id (see configEntryId). Like
 * /save it edits the text, so the rest stays as you wrote it: an "ignore" there gets
 * the new list, else one is added after the entry's last key, on its own line in an
 * entry that has one key per line:
 *
 *   { "id": "lab", "host": "127.0.0.1" }  -> { "id": "lab", "host": "127.0.0.1", "ignore": ["spambot"] }
 *
 * Throws if the text is not a JSON object, or its "servers" is not a list.
 */
export function setIgnoreInConfigText(text: string, serverId: string, list: readonly string[]): string | undefined {
  const { servers } = parseConfigText(text);
  const index = (servers ?? []).findIndex((s) => isRecord(s) && configEntryId(s) === serverId);
  if (index === -1) return undefined;
  const root = jsonSpans(text);
  const entry = root.members?.find((m) => m.key === "servers")?.value.items?.[index];
  if (!entry?.members) return undefined;
  const value = `[${list.map((x) => JSON.stringify(x)).join(", ")}]`;
  const existing = entry.members.findLast((m) => m.key === "ignore");
  let result: string;
  if (existing) {
    result = text.slice(0, existing.value.start) + value + text.slice(existing.value.end);
  } else {
    const last = entry.members.at(-1);
    if (!last) {
      result = `${text.slice(0, entry.start)}{ "ignore": ${value} }${text.slice(entry.end)}`;
    } else {
      // One key per line: the new one goes on its own line, indented like the last.
      const lineStart = text.lastIndexOf("\n", last.value.start) + 1;
      const ownLine = lineStart > entry.start;
      const indent = /^[^\S\n]*/.exec(text.slice(lineStart))?.[0] ?? "";
      const newline = text.includes("\r\n") ? "\r\n" : "\n";
      const added = ownLine ? `,${newline}${indent}"ignore": ${value}` : `, "ignore": ${value}`;
      result = text.slice(0, last.value.end) + added + text.slice(last.value.end);
    }
  }
  // The same config with only this list changed, or honk changed something else.
  const expected = JSON.parse(text) as { servers: Record<string, unknown>[] };
  expected.servers[index]!.ignore = [...list];
  if (JSON.stringify(JSON.parse(result)) !== JSON.stringify(expected)) {
    throw new Error('honk could not find where to write "ignore"');
  }
  return result;
}

/**
 * Writes the "ignore" list of server `serverId` in the config file (#361). It reads the
 * file now, as saveServerToConfig does. False when the file has no entry for that server.
 */
export function saveIgnoreToConfig(configPath: string, serverId: string, list: readonly string[]): boolean {
  const path = configFileTarget(configPath);
  if (!existsSync(path)) return false;
  const text = setIgnoreInConfigText(readFileSync(path, "utf-8"), serverId, list);
  if (text === undefined) return false;
  writeFileAtomic(path, text);
  return true;
}

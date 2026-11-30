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
import { configFileTarget, matchesHost } from "./config.ts";
import { resolvePort } from "./connectTarget.ts";
import { isRecord } from "./state.ts";
import { writeFileAtomic } from "./writeFileAtomic.ts";

/** A server as /save writes it: only what differs from the defaults, and never a password. */
export interface SavedServer {
  id: string;
  /** The Network's name, such as "OverTheWire", shown before the server says it. */
  name?: string;
  host: string;
  port?: number;
  tls?: boolean;
  nick: string;
  channels?: string[];
}

/**
 * The entry for a server: no port when it is TLS on 6697, the default, and "tls" only
 * when the port's rule would say otherwise (TLS on every port but 6667).
 */
export function savedServer(s: {
  id: string;
  name: string;
  host: string;
  port: number;
  tls: boolean;
  nick: string;
  channels: readonly string[];
}): SavedServer {
  const port = s.tls && s.port === resolvePort({}).port ? undefined : s.port;
  return {
    id: s.id,
    ...(s.name !== s.host ? { name: s.name } : {}),
    host: s.host,
    ...(port !== undefined ? { port } : {}),
    ...(s.tls !== resolvePort({ port }).tls ? { tls: s.tls } : {}),
    nick: s.nick,
    ...(s.channels.length > 0 ? { channels: [...s.channels] } : {}),
  };
}

/** One line of JSON with spaces, as people write it: { "id": "x", "channels": ["#a", "#b"] }. */
export function entryText(entry: SavedServer): string {
  const value = (v: unknown) => (Array.isArray(v) ? `[${v.map((x) => JSON.stringify(x)).join(", ")}]` : JSON.stringify(v));
  return `{ ${Object.entries(entry).map(([k, v]) => `${JSON.stringify(k)}: ${value(v)}`).join(", ")} }`;
}

export type SaveResult =
  | { kind: "saved"; path: string; text: string }
  | { kind: "same-host" | "same-id"; path: string };

/**
 * The config text with `entry` added at the end of its "servers" array, or a new
 * "servers" key. Returns "same-host" if a server there has the same host and port, and
 * "same-id" if one has the same id, by the loader's rule (id, else name, else host).
 * Throws if the text is not a JSON object, or its "servers" is not an array. The new
 * lines end like the file's: "\r\n" in a file that uses it.
 */
export function addServerToConfigText(text: string, entry: SavedServer): string | "same-host" | "same-id" {
  if (text.trim() === "") return `{\n  "servers": [\n    ${entryText(entry)}\n  ]\n}\n`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`it is not valid JSON: ${(err as Error).message.replace(/^JSON Parse error: /, "")}`);
  }
  if (!isRecord(parsed)) throw new Error("the config file is not a JSON object");
  const servers = parsed.servers;
  if (servers !== undefined && !Array.isArray(servers)) throw new Error('"servers" in the config file is not a list');
  const port = entry.port ?? resolvePort({ tls: entry.tls }).port;
  const others = (servers ?? []).filter(isRecord);
  if (others.some((s) => typeof s.host === "string" && matchesHost({ host: s.host, port: portOf(s) }, entry.host, port))) {
    return "same-host";
  }
  if (others.some((s) => (s.id || s.name || s.host) === entry.id)) return "same-id";

  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const added = servers === undefined ? addServersKey(text, entry) : appendToServers(text, entry);
  // The parts honk added use "\n"; a CRLF file gets "\r\n" in them too.
  const result = eol === "\n" ? added : added.replace(/\r?\n/g, "\r\n");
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
  if (inside.trim() === "") {
    const item = `${outer}  `;
    return `${text.slice(0, open + 1)}\n${item}${entryText(entry)}\n${outer}${text.slice(close)}`;
  }
  // After the last item, on its own line, indented like that item's line.
  const end = open + 1 + inside.trimEnd().length;
  const itemLine = text.lastIndexOf("\n", end - 1) + 1;
  const sameLine = itemLine <= open;
  const item = sameLine ? `${outer}  ` : (/^[^\S\n]*/.exec(text.slice(itemLine))?.[0] ?? `${outer}  `);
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
 */
export function saveServerToConfig(configPath: string, entry: SavedServer): SaveResult {
  const path = configFileTarget(configPath);
  const before = existsSync(path) ? readFileSync(path, "utf-8") : "";
  const text = addServerToConfigText(before, entry);
  if (text === "same-host" || text === "same-id") return { kind: text, path: configPath };
  writeFileAtomic(path, text);
  return { kind: "saved", path: configPath, text: entryText(entry) };
}

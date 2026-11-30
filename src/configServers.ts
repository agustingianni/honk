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
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { matchesHost } from "./config.ts";
import { resolvePort } from "./connectTarget.ts";
import { isRecord } from "./state.ts";
import { writeFileAtomic } from "./writeFileAtomic.ts";

/** A server as /save writes it: only what differs from the defaults, and never a password. */
export interface SavedServer {
  id: string;
  host: string;
  port?: number;
  tls?: boolean;
  nick: string;
  channels?: string[];
}

/**
 * The entry for a server at `host`:`port`: the port only when it is not the default for
 * its TLS setting, and "tls" only when the port alone would say otherwise.
 */
export function savedServer(s: { id: string; host: string; port: number; tls: boolean; nick: string; channels: readonly string[] }): SavedServer {
  const byPort = resolvePort({ port: s.port }).tls;
  const port = s.port === resolvePort({ tls: s.tls }).port ? undefined : s.port;
  return {
    id: s.id,
    host: s.host,
    ...(port !== undefined ? { port } : {}),
    // Without a port, the default port says TLS; with one, the port's rule does.
    ...(s.tls !== (port === undefined ? true : byPort) ? { tls: s.tls } : {}),
    nick: s.nick,
    ...(s.channels.length > 0 ? { channels: [...s.channels] } : {}),
  };
}

/** One line of JSON with spaces, as people write it: { "id": "x", "channels": ["#a", "#b"] }. */
export function entryText(entry: SavedServer): string {
  const value = (v: unknown) => (Array.isArray(v) ? `[${v.map((x) => JSON.stringify(x)).join(", ")}]` : JSON.stringify(v));
  return `{ ${Object.entries(entry).map(([k, v]) => `${JSON.stringify(k)}: ${value(v)}`).join(", ")} }`;
}

export type SaveResult = { kind: "saved"; path: string; text: string } | { kind: "already"; path: string };

/**
 * The config text with `entry` added at the end of its "servers" array, or a new
 * "servers" key. Returns "already" if a server there has the same host and port, or the
 * same id. Throws if the text is not a JSON object, or its "servers" is not an array.
 */
export function addServerToConfigText(text: string, entry: SavedServer): string | "already" {
  if (text.trim() === "") return `{\n  "servers": [\n    ${entryText(entry)}\n  ]\n}\n`;
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) throw new Error("the config file is not a JSON object");
  const servers = parsed.servers;
  if (servers !== undefined && !Array.isArray(servers)) throw new Error('"servers" in the config file is not a list');
  const port = entry.port ?? resolvePort({ tls: entry.tls }).port;
  const taken = (servers ?? []).some(
    (s) => isRecord(s) && (s.id === entry.id || (typeof s.host === "string" && matchesHost({ host: s.host, port: portOf(s) }, entry.host, port))),
  );
  if (taken) return "already";

  const result = servers === undefined ? addServersKey(text, entry) : appendToServers(text, entry);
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
  const path = existsSync(configPath) ? realpathSync(configPath) : configPath;
  const before = existsSync(path) ? readFileSync(path, "utf-8") : "";
  const text = addServerToConfigText(before, entry);
  if (text === "already") return { kind: "already", path: configPath };
  writeFileAtomic(path, text);
  return { kind: "saved", path: configPath, text: entryText(entry) };
}

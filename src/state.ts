/**
 * What honk remembers between runs that is not a setting: which omnibox actions you used
 * last, so they rank first among equal matches (see Omnibox.rankActions), the DMs that
 * were open, so they open again at the next start, the Pinned buffers in their order
 * (see src/irc/pins.ts), the buffer on screen at quit, so the next start opens on it,
 * whether the sidebar shows only the Pinned and unread Buffers (Alt+H, #272),
 * the channels a server renamed, so the config's old name
 * joins the new one (see src/irc/channelRenames.ts), a hash of each server's last
 * message of the day, so an unchanged one shows as a single line (see src/irc/motd.ts),
 * and the servers you added with /connect or --server, so they come back (docs/adr/0006).
 * It lives apart from the config, which you edit by hand:
 *
 *   $XDG_STATE_HOME/honk/state.json, or ~/.local/state/honk/state.json
 *
 *   {
 *     "version": 1,
 *     "recentActions": { "cmd-clear": 3, "cmd-theme": 2, "cmd-reconnect": 1 },
 *     "openDms": { "libera": ["erin", "NickServ"] },
 *     "pins": [["libera", "#rust"], ["oftc", "#rust"], ["libera", "erin"]],
 *     "active": { "server": "libera", "buffer": "#rust" },
 *     "sidebarHideRead": true,
 *     "channelRenames": { "libera": { "#honk": "#goose" } },
 *     "motds": { "libera": "3f2a9c41d07be815" },
 *     "servers": {
 *       "/home/goose/.config/honk/config.json": [
 *         { "id": "ircs.overthewire.org", "host": "ircs.overthewire.org", "port": 6697, "tls": true,
 *           "nick": "goose", "channels": ["#wargames"], "name": "OverTheWire", "connect": true }
 *       ]
 *     }
 *   }
 *
 * A missing or broken file means no history. Nothing here ever stops honk.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type AddedServer, newServerId, sameHost, serversFor } from "./config.ts";
import { mergeChannels, resolvePort } from "./connectTarget.ts";
import type { ChannelRenames } from "./irc/channelRenames.ts";
import { parseFingerprint } from "./irc/protocol/certErrors.ts";
import { fitsJoin } from "./irc/protocol/splitter.ts";
import type { Pin } from "./irc/pins.ts";
import type { ActiveBuffer, ServerConfig } from "./types.ts";
import { writeFileAtomic } from "./writeFileAtomic.ts";

export interface HonkState {
  /** Action key -> when it was last used: 1 is the oldest, higher is more recent. */
  recentActions: Record<string, number>;
  /** Server id -> the nicks of its open DMs, in sidebar order. */
  openDms: Record<string, string[]>;
  /** The Pinned buffers in their order. The file keeps each as [server id, buffer name]. */
  pins: Pin[];
  /** The buffer on screen when honk quit. The file keeps it as { server, buffer }. */
  active: ActiveBuffer | null;
  /** The sidebar shows only the Pinned and unread Buffers (Alt+H). A Client setting, as recentActions is (docs/adr/0008). */
  sidebarHideRead: boolean;
  /** Server id -> old channel name -> the name the server renamed it to. */
  channelRenames: Record<string, ChannelRenames>;
  /** Server id -> the hash of the last message of the day it sent (see src/irc/motd.ts). */
  motds: Record<string, string>;
  /**
   * Config file path -> the servers added with /connect or --server that logged in once,
   * in sidebar order. Each config has its own, so `honk --config test.json` does not
   * connect to the servers of your usual one.
   */
  servers: Record<string, RememberedServer[]>;
}

/**
 * A server you added while honk ran (/connect, or --server on the command line), saved
 * after its first login so it comes back at the next start. Never a password: those
 * belong in the config. See docs/adr/0006.
 */
export interface RememberedServer {
  id: string;
  host: string;
  port: number;
  tls: boolean;
  nick: string;
  /** The channels you were in, or meant to join, in sidebar order. */
  channels: string[];
  /**
   * The key of each of `channels` that has one, such as {"#locked": "sekrit"}: the one you
   * gave /join, or the one a MODE +k set while you were in it. See docs/adr/0006.
   */
  channelKeys?: Record<string, string>;
  /** The Network's name from 005 NETWORK, such as "OverTheWire". */
  name?: string;
  /** Connect at the next start: false after a /disconnect. */
  connect: boolean;
  /** The certificate pin set with /trust or /connect -fingerprint (#180). Not a secret. */
  tlsFingerprint?: string;
}

/** The most actions remembered. VS Code keeps 50 too. */
export const MAX_RECENT_ACTIONS = 50;

export function defaultStatePath(env: Record<string, string | undefined> = process.env): string {
  return join(stateDir(env), "state.json");
}

/** The STS policies servers gave (#158), next to state.json. See src/irc/protocol/sts.ts. */
export function defaultStsPath(env: Record<string, string | undefined> = process.env): string {
  return join(stateDir(env), "sts.json");
}

/** The saved Channel lists (#301), one file per Server. See src/irc/channelListStore.ts. */
export function defaultChannelListDir(env: Record<string, string | undefined> = process.env): string {
  return join(stateDir(env), "channels");
}

function stateDir(env: Record<string, string | undefined>): string {
  return join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "honk");
}

export function emptyState(): HonkState {
  return { recentActions: {}, openDms: {}, pins: [], active: null, sidebarHideRead: false, channelRenames: {}, motds: {}, servers: {} };
}

/** The state in `path`, or an empty one if the file is missing or not what honk wrote. */
export function loadState(path: string): HonkState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return emptyState();
  }
  if (!isRecord(parsed)) return emptyState();
  return {
    recentActions: recentActionsOf(parsed.recentActions),
    openDms: openDmsOf(parsed.openDms),
    pins: pinsOf(parsed.pins),
    active: activeOf(parsed.active),
    sidebarHideRead: parsed.sidebarHideRead === true,
    channelRenames: channelRenamesOf(parsed.channelRenames),
    motds: motdsOf(parsed.motds),
    servers: serversOf(parsed.servers),
  };
}

/** A JSON object: not null, not an array. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The actions with a number, renumbered. Anything else is none. */
function recentActionsOf(value: unknown): Record<string, number> {
  if (!isRecord(value)) return {};
  const entries = Object.entries(value).filter(
    (e): e is [string, number] => typeof e[1] === "number" && Number.isFinite(e[1]),
  );
  return renumber(entries);
}

/** The servers with a list of nicks. A value that is not a non-empty string is dropped. */
function openDmsOf(value: unknown): Record<string, string[]> {
  if (!isRecord(value)) return {};
  const result: Record<string, string[]> = {};
  for (const [serverId, nicks] of Object.entries(value)) {
    if (!Array.isArray(nicks)) continue;
    const kept = nicks.filter((n): n is string => typeof n === "string" && n !== "");
    if (kept.length > 0) result[serverId] = kept;
  }
  return result;
}

/** { server, buffer } with two non-empty strings, or none. */
function activeOf(value: unknown): ActiveBuffer | null {
  if (!isRecord(value)) return null;
  const { server, buffer } = value;
  if (typeof server !== "string" || server === "" || typeof buffer !== "string" || buffer === "") return null;
  return { serverId: server, buffer };
}

/** The servers with old name -> new name pairs. A pair that is not two non-empty strings is dropped. */
function channelRenamesOf(value: unknown): Record<string, ChannelRenames> {
  if (!isRecord(value)) return {};
  const result: Record<string, ChannelRenames> = {};
  for (const [serverId, renames] of Object.entries(value)) {
    if (!isRecord(renames)) continue;
    const kept = Object.entries(renames).filter(
      (e): e is [string, string] => e[0] !== "" && typeof e[1] === "string" && e[1] !== "",
    );
    if (kept.length > 0) result[serverId] = Object.fromEntries(kept);
  }
  return result;
}

/** The servers with a hash. A hash that is not a non-empty string is dropped. */
function motdsOf(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter((e): e is [string, string] => typeof e[1] === "string" && e[1] !== ""),
  );
}

/** The config paths with a list of servers. */
function serversOf(value: unknown): Record<string, RememberedServer[]> {
  if (!isRecord(value)) return {};
  const result: Record<string, RememberedServer[]> = {};
  for (const [path, list] of Object.entries(value)) {
    const kept = serverListOf(list);
    if (kept.length > 0) result[path] = kept;
  }
  return result;
}

/** The servers with every field of the right type. Anything else is dropped. */
function serverListOf(value: unknown): RememberedServer[] {
  if (!Array.isArray(value)) return [];
  const result: RememberedServer[] = [];
  for (const s of value) {
    if (!isRecord(s)) continue;
    const { id, host, port, tls, nick, channels, channelKeys, name, connect, tlsFingerprint } = s;
    if (typeof id !== "string" || id === "" || typeof host !== "string" || host === "") continue;
    if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) continue;
    if (typeof tls !== "boolean" || typeof nick !== "string" || nick === "" || typeof connect !== "boolean") continue;
    if (result.some((r) => r.id === id)) continue;
    const kept = Array.isArray(channels) ? channels.filter((c): c is string => typeof c === "string" && c !== "") : [];
    // A bad pin is dropped, not the server: it then asks for /trust again. So is one
    // without TLS, which nothing would check.
    const pin = tls ? parseFingerprint(tlsFingerprint) : undefined;
    const savedKeys = keysOf(channelKeys, kept);
    result.push({
      id,
      host,
      port,
      tls,
      nick,
      channels: kept,
      ...(savedKeys ? { channelKeys: savedKeys } : {}),
      ...(typeof name === "string" && name !== "" ? { name } : {}),
      connect,
      ...(pin ? { tlsFingerprint: pin } : {}),
    });
  }
  return result;
}

/**
 * The keys of `channels` in `value`. A key of another channel is dropped, and so is one
 * a JOIN can't carry: empty, or with a space, a comma or a line break.
 */
function keysOf(value: unknown, channels: readonly string[]): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const kept = Object.entries(value).filter(
    (e): e is [string, string] =>
      channels.includes(e[0]) && typeof e[1] === "string" && e[1] !== "" && fitsJoin({ name: e[0], key: e[1] }),
  );
  return kept.length > 0 ? Object.fromEntries(kept) : undefined;
}

/** The saved keys of `r`, as the ServerConfig field honk joins its channels with. */
function channelKeysOf(r: RememberedServer): Pick<ServerConfig, "channelKeys"> {
  return r.channelKeys ? { channelKeys: { ...r.channelKeys } } : {};
}

/** A server to add at startup, and whether it is one honk remembers (see IrcManager.addServer). */
export interface StartServer {
  config: ServerConfig;
  added?: "new" | "remembered" | "link";
  /** A link opened this remembered server: the nick and the connect honk keeps saving (see IrcManager.addServer).*/
  link?: LinkOnly;
}

/** What a link changed on a remembered server, which honk does not save. */
export interface LinkOnly {
  savedNick: string;
  /** Whether it was saved to connect at the start: the link connects it for this run only. */
  savedConnect: boolean;
}

/**
 * The servers to add at startup: the config's, then the remembered ones (`saved`). The
 * config wins: a remembered server with the host and port of a config server, or its id,
 * is left out, and the next save drops it. The server a link or --server added
 * (`added`) takes the place of a remembered one on its host and port, with both lists
 * of channels and the remembered nick unless the command line named one, so it keeps
 * what honk remembered. On another port it gets an id of its own. An "irc://" link
 * (`added.plainLink`) takes a remembered server by the /connect rule (serversFor),
 * and keeps its TLS and port. A link changes nothing that honk saves (docs/adr/0006):
 * its new server is "link", and on a remembered one its nick is for this run only.
 */
export function startServers(
  configured: readonly ServerConfig[],
  added: AddedServer | undefined,
  saved: readonly RememberedServer[],
): StartServer[] {
  const addedId = added?.id;
  const plain = added?.plainLink;
  // A config server without a port uses the default one.
  const at = (r: RememberedServer, c: ServerConfig) => sameHost(c.host, r.host) && resolvePort(c).port === r.port;
  const fromFile = configured.filter((c) => c.id !== addedId);
  // The config wins its ids before the command line's server looks for its remembered one.
  let rest = saved.filter((r) => !fromFile.some((c) => c.id === r.id));
  const start: StartServer[] = configured.map((config) => {
    if (config.id !== addedId) return { config };
    const same = plain ? serversFor(rest, { host: config.host, plainIfNew: true, ...plain }, (r) => r)[0] : rest.find((r) => at(r, config));
    if (same) {
      rest = rest.filter((r) => r !== same);
      const channels = mergeChannels(same.channels, config.channels ?? []);
      const nick = added?.nickGiven ? config.nick : same.nick;
      const pin = same.tlsFingerprint ? { tlsFingerprint: same.tlsFingerprint } : {};
      const where = plain ? { port: same.port, tls: same.tls } : {};
      const back = { ...config, ...where, id: same.id, name: same.name ?? config.name, nick, channels, ...channelKeysOf(same), ...pin };
      if (!added?.link) return { config: back, added: "remembered" };
      return { config: back, added: "remembered", link: { savedNick: added.linkNick ? same.nick : nick, savedConnect: same.connect } };
    }
    const taken = (id: string) => rest.some((r) => r.id === id) || fromFile.some((c) => c.id === id);
    const id = taken(config.id) ? newServerId(config.host, resolvePort(config).port, taken) : config.id;
    return { config: { ...config, id }, added: added?.link ? "link" : "new" };
  });
  for (const r of rest) {
    if (start.some((s) => s.config.id === r.id || at(r, s.config))) continue;
    const config: ServerConfig = {
      id: r.id,
      ...(r.name ? { name: r.name } : {}),
      host: r.host,
      port: r.port,
      tls: r.tls,
      nick: r.nick,
      channels: [...r.channels],
      ...channelKeysOf(r),
      autoConnect: r.connect,
      ...(r.tlsFingerprint ? { tlsFingerprint: r.tlsFingerprint } : {}),
    };
    start.push({ config, added: "remembered" });
  }
  return start;
}

/**
 * The id that the configured server `id` got in `start`: startServers keeps the config's
 * order, but may give the command line's server a remembered id or a new one.
 */
export function startedId(configured: readonly ServerConfig[], start: readonly StartServer[], id: string): string | undefined {
  const i = configured.findIndex((c) => c.id === id);
  return i === -1 ? undefined : start[i]?.config.id;
}

/** The pins that are a pair of non-empty strings. Anything else is dropped. */
function pinsOf(value: unknown): Pin[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (pin): pin is [string, string] =>
        Array.isArray(pin) && pin.length === 2 && pin.every((part) => typeof part === "string" && part !== ""),
    )
    .map(([serverId, buffer]) => ({ serverId, buffer }));
}

/**
 * The saved pins of the servers in this config (`serverIds`), in their order. honk
 * drops the pins of a server removed from the config at startup.
 */
export function pinsOfServers(saved: readonly Pin[], serverIds: readonly string[]): Pin[] {
  const ours = new Set(serverIds);
  return saved.filter((pin) => ours.has(pin.serverId));
}

/**
 * A value to save for each server, such as its open DMs: `now` for the servers of this
 * run (`serverIds`), and the saved ones of every other server, so a server left out of
 * this config, or used by another honk with another config, keeps its own.
 */
export function withServerEntries<T>(
  saved: Readonly<Record<string, T>>,
  serverIds: readonly string[],
  now: Readonly<Record<string, T>>,
): Record<string, T> {
  const ours = new Set(serverIds);
  const kept = Object.entries(saved).filter(([id]) => !ours.has(id));
  // `now` may hold servers that are not saved, such as the demo's after /demo.
  const current = Object.entries(now).filter(([id]) => ours.has(id));
  return { ...Object.fromEntries(kept), ...Object.fromEntries(current) };
}

/**
 * `recent` with `key` as the most recent action. Only the newest MAX_RECENT_ACTIONS stay,
 * numbered 1 to n, so the numbers never grow.
 */
export function withActionUsed(
  recent: Readonly<Record<string, number>>,
  key: string,
): Record<string, number> {
  const others = Object.entries(recent).filter(([k]) => k !== key);
  return renumber([...others, [key, Number.POSITIVE_INFINITY]]);
}

/** Oldest first, then numbered 1 to n, keeping the newest MAX_RECENT_ACTIONS. */
function renumber(entries: [string, number][]): Record<string, number> {
  const newest = entries.sort((a, b) => a[1] - b[1]).slice(-MAX_RECENT_ACTIONS);
  return Object.fromEntries(newest.map(([k], i) => [k, i + 1]));
}

/**
 * Writes the state to `path`, creating its folder. It writes a temporary file and renames
 * it, so a crash mid-write leaves the old file whole. It is synchronous: the file is
 * small, and a /quit right after a change must not lose it.
 */
export function saveState(path: string, state: HonkState): void {
  const pins = state.pins.map((pin) => [pin.serverId, pin.buffer]);
  const active = state.active ? { server: state.active.serverId, buffer: state.active.buffer } : null;
  // Channel keys are secrets: only you may read the file (not on Windows).
  writeFileAtomic(path, `${JSON.stringify({ version: 1, ...state, pins, active }, null, 2)}\n`, { secret: true });
}

/**
 * What honk remembers between runs that is not a setting: which omnibox actions you used
 * last, so they rank first among equal matches (see Omnibox.rankActions), the DMs that
 * were open, so they open again at the next start, the Pinned buffers in their order
 * (see src/irc/pins.ts), the channels a server renamed, so the config's old name
 * joins the new one (see src/irc/channelRenames.ts), a hash of each server's last
 * message of the day, so an unchanged one shows as a single line (see src/irc/motd.ts),
 * and the servers you added with /connect or a URL, so they come back (docs/adr/0006).
 * It lives apart from the config, which you edit by hand:
 *
 *   $XDG_STATE_HOME/honk/state.json, or ~/.local/state/honk/state.json
 *
 *   {
 *     "version": 1,
 *     "recentActions": { "cmd-clear": 3, "cmd-theme": 2, "cmd-reconnect": 1 },
 *     "openDms": { "libera": ["erin", "NickServ"] },
 *     "pins": [["libera", "#rust"], ["oftc", "#rust"], ["libera", "erin"]],
 *     "channelRenames": { "libera": { "#honk": "#goose" } },
 *     "motds": { "libera": "3f2a9c41d07be815" },
 *     "servers": [
 *       { "id": "ircs.overthewire.org", "host": "ircs.overthewire.org", "port": 6697, "tls": true,
 *         "nick": "goose", "channels": ["#wargames"], "name": "OverTheWire", "connect": true }
 *     ]
 *   }
 *
 * A missing or broken file means no history. Nothing here ever stops honk.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { matchesHost } from "./config.ts";
import type { ChannelRenames } from "./irc/channelRenames.ts";
import type { Pin } from "./irc/pins.ts";
import type { ServerConfig } from "./types.ts";
import { writeFileAtomic } from "./writeFileAtomic.ts";

export interface HonkState {
  /** Action key -> when it was last used: 1 is the oldest, higher is more recent. */
  recentActions: Record<string, number>;
  /** Server id -> the nicks of its open DMs, in sidebar order. */
  openDms: Record<string, string[]>;
  /** The Pinned buffers in their order. The file keeps each as [server id, buffer name]. */
  pins: Pin[];
  /** Server id -> old channel name -> the name the server renamed it to. */
  channelRenames: Record<string, ChannelRenames>;
  /** Server id -> the hash of the last message of the day it sent (see src/irc/motd.ts). */
  motds: Record<string, string>;
  /** The servers added with /connect or a URL that logged in once, in sidebar order. */
  servers: RememberedServer[];
}

/**
 * A server you added while honk ran (/connect, or a URL on the command line), saved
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
  /** The Network's name from 005 NETWORK, such as "OverTheWire". */
  name?: string;
  /** Connect at the next start: false after a /disconnect. */
  connect: boolean;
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
  return { recentActions: {}, openDms: {}, pins: [], channelRenames: {}, motds: {}, servers: [] };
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

/** The servers with every field of the right type. Anything else is dropped. */
function serversOf(value: unknown): RememberedServer[] {
  if (!Array.isArray(value)) return [];
  const result: RememberedServer[] = [];
  for (const s of value) {
    if (!isRecord(s)) continue;
    const { id, host, port, tls, nick, channels, name, connect } = s;
    if (typeof id !== "string" || id === "" || typeof host !== "string" || host === "") continue;
    if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) continue;
    if (typeof tls !== "boolean" || typeof nick !== "string" || nick === "" || typeof connect !== "boolean") continue;
    if (result.some((r) => r.id === id)) continue;
    const kept = Array.isArray(channels) ? channels.filter((c): c is string => typeof c === "string" && c !== "") : [];
    result.push({ id, host, port, tls, nick, channels: kept, ...(typeof name === "string" && name !== "" ? { name } : {}), connect });
  }
  return result;
}

/**
 * The remembered servers to add at startup, as configs. One that the config already has
 * (the same host and port), or whose id a config server took, is left out: the config
 * wins, and the next save drops it.
 */
export function rememberedToRestore(saved: readonly RememberedServer[], configured: readonly ServerConfig[]): ServerConfig[] {
  return saved
    .filter((r) => !configured.some((c) => c.id === r.id || matchesHost(c, r.host, r.port)))
    .map((r) => ({
      id: r.id,
      name: r.name ?? r.host,
      host: r.host,
      port: r.port,
      tls: r.tls,
      nick: r.nick,
      channels: [...r.channels],
      autoConnect: r.connect,
    }));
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
  writeFileAtomic(path, `${JSON.stringify({ version: 1, ...state, pins }, null, 2)}\n`);
}

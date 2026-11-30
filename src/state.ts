/**
 * What honk remembers between runs that is not a setting: which omnibox actions you used
 * last, so they rank first among equal matches (see Omnibox.rankActions), the DMs that
 * were open, so they open again at the next start, and the Pinned buffers in their order
 * (see src/irc/pins.ts). It lives apart from the config, which you edit by hand:
 *
 *   $XDG_STATE_HOME/honk/state.json, or ~/.local/state/honk/state.json
 *
 *   {
 *     "version": 1,
 *     "recentActions": { "cmd-clear": 3, "cmd-theme": 2, "cmd-reconnect": 1 },
 *     "openDms": { "libera": ["erin", "NickServ"] },
 *     "pins": [["libera", "#rust"], ["oftc", "#rust"], ["libera", "erin"]]
 *   }
 *
 * A missing or broken file means no history. Nothing here ever stops honk.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Pin } from "./irc/pins.ts";

export interface HonkState {
  /** Action key -> when it was last used: 1 is the oldest, higher is more recent. */
  recentActions: Record<string, number>;
  /** Server id -> the nicks of its open DMs, in sidebar order. */
  openDms: Record<string, string[]>;
  /** The Pinned buffers in their order. The file keeps each as [server id, buffer name]. */
  pins: Pin[];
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
  return { recentActions: {}, openDms: {}, pins: [] };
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
 * The open DMs to save: `now` for the servers of this run (`serverIds`), and the saved
 * ones of every other server, so a server left out of this config, or used by another
 * honk with another config, keeps its DMs.
 */
export function withOpenDms(
  saved: Readonly<Record<string, string[]>>,
  serverIds: readonly string[],
  now: Readonly<Record<string, string[]>>,
): Record<string, string[]> {
  const ours = new Set(serverIds);
  const kept = Object.entries(saved).filter(([id]) => !ours.has(id));
  return { ...Object.fromEntries(kept), ...now };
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
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  const pins = state.pins.map((pin) => [pin.serverId, pin.buffer]);
  writeFileSync(tmp, `${JSON.stringify({ version: 1, ...state, pins }, null, 2)}\n`);
  renameSync(tmp, path);
}

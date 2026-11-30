/**
 * Where each Server's Channel list is kept between runs (#301), so the picker has a list
 * to show at once after a start, while a new LIST loads:
 *
 *   ~/.local/state/honk/channels/libera.json
 *   { "version": 1, "savedAt": 1764497734000, "includeSmall": false,
 *     "channels": [{ "name": "#rust", "users": 1051, "topic": "Rust language" }] }
 *
 * See ChannelLists (channelList.ts) for when a list is saved and loaded.
 */

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChannelEntry } from "./channelList.ts";

export interface SavedChannelList {
  /** When the list was complete (ms since the epoch). */
  readonly savedAt: number;
  /** It was asked for as `LIST >0`. See ChannelList.includeSmall. */
  readonly includeSmall: boolean;
  readonly channels: readonly ChannelEntry[];
}

export interface ChannelListStore {
  /** The saved list of a Server, by its `id`, or undefined when there is none. */
  load(serverId: string): SavedChannelList | undefined;
  save(serverId: string, list: SavedChannelList): void;
}

/** A store that keeps lists only while honk runs: for tests and the demo. */
export function memoryChannelListStore(): ChannelListStore {
  const lists = new Map<string, SavedChannelList>();
  return {
    load: (serverId) => lists.get(serverId),
    save: (serverId, list) => void lists.set(serverId, list),
  };
}

const VERSION = 1;

/**
 * A store with one JSON file per Server in `dir`. The file is named after the Server
 * `id`, encoded, so an id such as "my/server" stays one file: `my%2Fserver.json`.
 *
 * A missing, broken or unknown file loads as no list, and the next complete list writes
 * over it. A write that fails is dropped: the list is still shown for this run.
 */
export function fileChannelListStore(dir: string): ChannelListStore {
  const file = (serverId: string) => join(dir, `${encodeURIComponent(serverId)}.json`);
  return {
    load: (serverId) => {
      try {
        return parse(JSON.parse(readFileSync(file(serverId), "utf8")));
      } catch {
        return undefined;
      }
    },
    save: (serverId, list) => {
      const path = file(serverId);
      // A temp file per process: two honks never rename each other's half-written file.
      const tmp = `${path}.${process.pid}.tmp`;
      try {
        mkdirSync(dir, { recursive: true });
        writeFileSync(tmp, JSON.stringify({ version: VERSION, ...list }));
        renameSync(tmp, path);
      } catch {
        // Not saved: the next start shows no list until LIST answers, as before #301.
        rmSync(tmp, { force: true });
      }
    },
  };
}

/** The list in a file's JSON, or undefined when it is not one honk wrote. */
function parse(data: unknown): SavedChannelList | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const { version, savedAt, includeSmall, channels } = data as Record<string, unknown>;
  if (version !== VERSION || typeof savedAt !== "number" || !Array.isArray(channels)) return undefined;
  if (!channels.every(isEntry)) return undefined;
  return { savedAt, includeSmall: includeSmall === true, channels };
}

function isEntry(e: unknown): e is ChannelEntry {
  if (typeof e !== "object" || e === null) return false;
  const { name, users, topic } = e as Record<string, unknown>;
  return typeof name === "string" && typeof users === "number" && typeof topic === "string";
}

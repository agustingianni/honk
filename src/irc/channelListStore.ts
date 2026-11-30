/**
 * Where each Server's Channel list is kept between runs (#301), so the picker has a list
 * to show at once after a start, while a new LIST loads:
 *
 *   ~/.local/state/honk/channels/3f9a1c07b2e4d856.json
 *   { "version": 1, "savedAt": 1764497734000, "includeSmall": false,
 *     "channels": [{ "name": "#rust", "users": 1051, "topic": "Rust language" }] }
 *
 * See ChannelLists (channelList.ts) for when a list is saved and loaded.
 */

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tooFarAhead } from "../clock.ts";
import { isRecord } from "../state.ts";
import { writeFileAtomic } from "../writeFileAtomic.ts";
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
 * A saved list older than this is not shown: after a week, the old list may mislead.
 * A file this old is deleted at the next start (see removeOld).
 */
export const SAVED_LIST_MAX_AGE_MS = 7 * 24 * 60 * 60_000;

/**
 * A store with one JSON file per Server in `dir` (see fileName).
 *
 * A missing, broken or unknown file loads as no list, and the next complete list writes
 * over it. A write that fails is dropped: the list is still shown for this run.
 */
export function fileChannelListStore(dir: string): ChannelListStore {
  removeOld(dir, Date.now());
  const file = (serverId: string) => join(dir, fileName(serverId));
  return {
    load: (serverId) => {
      try {
        return parse(JSON.parse(readFileSync(file(serverId), "utf8")));
      } catch {
        return undefined;
      }
    },
    save: (serverId, list) => {
      try {
        writeFileAtomic(file(serverId), JSON.stringify({ version: VERSION, ...list }));
      } catch {
        // Not saved: the next start shows no list until LIST answers, as before #301.
      }
    },
  };
}

/**
 * The file of a Server: 16 hex characters of the SHA-256 of its exact `id`. An id may
 * hold "/", and the macOS disk ignores case, so "Work" and "work" as names would be one
 * file. Nobody reads these names, so a hash is enough.
 */
function fileName(serverId: string): string {
  return `${createHash("sha256").update(serverId).digest("hex").slice(0, 16)}.json`;
}

/**
 * Deletes the files in `dir` that honk would not show, by the rule of ChannelLists.restore:
 * written more than SAVED_LIST_MAX_AGE_MS before `now`, or too far after it (a wrong clock).
 * They are the lists of servers no longer in the config, and temp files a crash left. It
 * goes by the file's time, not its savedAt, so no file is read: the two are the same, since
 * each file is written when its list is saved. Once per start, so a few stat calls.
 */
function removeOld(dir: string, now: number): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return; // No folder: the save failed too.
  }
  for (const name of names) {
    const path = join(dir, name);
    try {
      const at = statSync(path).mtimeMs;
      if (now - at > SAVED_LIST_MAX_AGE_MS || tooFarAhead(at, now)) rmSync(path, { force: true });
    } catch {
      // Gone already (another honk), or not a file: left as it is.
    }
  }
}

/** The list in a file's JSON, or undefined when it is not one honk wrote. */
function parse(data: unknown): SavedChannelList | undefined {
  if (!isRecord(data)) return undefined;
  const { version, savedAt, includeSmall, channels } = data;
  if (version !== VERSION || typeof savedAt !== "number" || !Array.isArray(channels)) return undefined;
  if (!channels.every(isEntry)) return undefined;
  return { savedAt, includeSmall: includeSmall === true, channels };
}

function isEntry(e: unknown): e is ChannelEntry {
  if (!isRecord(e)) return false;
  const { name, users, topic } = e;
  return typeof name === "string" && typeof users === "number" && typeof topic === "string";
}

import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileChannelListStore, SAVED_LIST_MAX_AGE_MS } from "./channelListStore.ts";

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A folder that does not exist yet, inside a new temp folder. */
function dir(): string {
  const root = mkdtempSync(join(tmpdir(), "honk-channels-"));
  made.push(root);
  return join(root, "channels");
}

const LIST = {
  savedAt: 1_764_497_734_000,
  includeSmall: true,
  channels: [{ name: "#rust", users: 1051, topic: "Rust language" }],
};

/** A file name made from a Server id: 16 hex characters of its hash. */
const HASHED = /^[0-9a-f]{16}\.json$/;

test("a saved list loads back, from one file for the Server id", () => {
  const d = dir();
  fileChannelListStore(d).save("libera", LIST);
  expect(readdirSync(d)).toEqual([expect.stringMatching(HASHED)]);
  expect(fileChannelListStore(d).load("libera")).toEqual(LIST);
  expect(fileChannelListStore(d).load("oftc")).toBeUndefined();
});

test("an id with / in it stays one file in the folder", () => {
  const d = dir();
  fileChannelListStore(d).save("../my/server", LIST);
  expect(readdirSync(d)).toEqual([expect.stringMatching(HASHED)]);
  expect(fileChannelListStore(d).load("../my/server")).toEqual(LIST);
});

test("ids that differ only in case keep separate lists, also on a disk that ignores case", () => {
  const d = dir();
  const store = fileChannelListStore(d);
  const other = { ...LIST, channels: [{ name: "#work", users: 3, topic: "" }] };
  store.save("Work", LIST);
  store.save("work", other);
  expect(store.load("Work")).toEqual(LIST);
  expect(store.load("work")).toEqual(other);
  // Two names on any disk, so a case-sensitive one (Linux CI) catches it too.
  expect(new Set(readdirSync(d).map((n) => n.toLowerCase())).size).toBe(2);
});

test("a broken file, or one of another version, loads as no list", () => {
  const d = dir();
  const store = fileChannelListStore(d);
  store.save("a", LIST);
  const names = readdirSync(d);
  expect(names).toHaveLength(1);
  const file = join(d, names[0]!);
  writeFileSync(file, "{ not json");
  expect(store.load("a")).toBeUndefined();
  writeFileSync(file, JSON.stringify({ ...LIST, version: 2 }));
  expect(store.load("a")).toBeUndefined();
  writeFileSync(file, JSON.stringify({ version: 1, savedAt: "today" }));
  expect(store.load("a")).toBeUndefined();
});

/** Sets a file's modification time to `ms` before now. */
function ageBy(path: string, ms: number): void {
  const at = (Date.now() - ms) / 1000;
  utimesSync(path, at, at);
}

test("a new store, at each start, deletes files older than 7 days: honk would not show them", () => {
  const d = dir();
  fileChannelListStore(d).save("removed", LIST);
  ageBy(join(d, readdirSync(d)[0]!), SAVED_LIST_MAX_AGE_MS + 60_000);
  writeFileSync(join(d, "libera.json"), "{}"); // a name from before the hash
  ageBy(join(d, "libera.json"), SAVED_LIST_MAX_AGE_MS + 60_000);
  writeFileSync(join(d, "future.json"), "{}"); // saved under a clock far ahead
  ageBy(join(d, "future.json"), -2 * 60 * 60_000);
  const store = fileChannelListStore(d);
  expect(readdirSync(d)).toEqual([]);
  expect(store.load("removed")).toBeUndefined();
});

test("a new store keeps files younger than 7 days", () => {
  const d = dir();
  fileChannelListStore(d).save("quiet", LIST);
  ageBy(join(d, readdirSync(d)[0]!), SAVED_LIST_MAX_AGE_MS - 60_000);
  expect(fileChannelListStore(d).load("quiet")).toEqual(LIST);
});

test("a new store with no folder yet makes none", () => {
  const d = dir();
  fileChannelListStore(d);
  expect(() => readdirSync(d)).toThrow();
});

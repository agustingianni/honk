import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileChannelListStore } from "./channelListStore.ts";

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

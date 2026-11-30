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

test("a saved list loads back, from a file named after the Server id", () => {
  const d = dir();
  fileChannelListStore(d).save("libera", LIST);
  expect(readdirSync(d)).toEqual(["libera.json"]);
  expect(fileChannelListStore(d).load("libera")).toEqual(LIST);
  expect(fileChannelListStore(d).load("oftc")).toBeUndefined();
});

test("an id with / in it stays one file in the folder", () => {
  const d = dir();
  fileChannelListStore(d).save("../my/server", LIST);
  expect(readdirSync(d)).toEqual(["..%2Fmy%2Fserver.json"]);
  expect(fileChannelListStore(d).load("../my/server")).toEqual(LIST);
});

test("a broken file, or one of another version, loads as no list", () => {
  const d = dir();
  const store = fileChannelListStore(d);
  store.save("a", LIST);
  writeFileSync(join(d, "a.json"), "{ not json");
  expect(store.load("a")).toBeUndefined();
  writeFileSync(join(d, "a.json"), JSON.stringify({ ...LIST, version: 2 }));
  expect(store.load("a")).toBeUndefined();
  writeFileSync(join(d, "a.json"), JSON.stringify({ version: 1, savedAt: "today" }));
  expect(store.load("a")).toBeUndefined();
});

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFileAtomic } from "./writeFileAtomic.ts";

let d: string;
beforeEach(() => {
  d = mkdtempSync(join(tmpdir(), "honk-atomic-"));
});
afterEach(() => rmSync(d, { recursive: true, force: true }));

test("it writes the text, making the folder, and leaves no temp file", () => {
  const path = join(d, "a", "b", "state.json");
  writeFileAtomic(path, "one\n");
  expect(readFileSync(path, "utf8")).toBe("one\n");
  writeFileAtomic(path, "two\n");
  expect(readFileSync(path, "utf8")).toBe("two\n");
  expect(readdirSync(join(d, "a", "b"))).toEqual(["state.json"]);
});

test("a failed rename throws, deletes the temp file, and keeps what was there", () => {
  // A folder with a file in it can't be replaced by a file.
  const path = join(d, "busy");
  mkdirSync(path);
  writeFileSync(join(path, "keep"), "x");
  expect(() => writeFileAtomic(path, "new")).toThrow();
  expect(readdirSync(d)).toEqual(["busy"]);
  expect(readdirSync(path)).toEqual(["keep"]);
});

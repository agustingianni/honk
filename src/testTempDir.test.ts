import { expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { tempDir } from "./testTempDir.ts";

let made = "";

test("tempDir makes a new empty folder, named after its prefix", () => {
  made = tempDir("state");
  expect(basename(made)).toStartWith("honk-state-");
  writeFileSync(join(made, "state.json"), "{}");
  expect(tempDir("state")).not.toBe(made);
});

test("the folder and what is in it are gone after the test", () => {
  expect(made).not.toBe(""); // the test above ran first
  expect(existsSync(made)).toBe(false);
});

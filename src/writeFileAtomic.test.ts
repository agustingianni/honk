import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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

const modeOf = (path: string) => statSync(path).mode & 0o777;

test("a new file is private (0600): it may hold a password, as the config does", () => {
  const path = join(d, "config.json");
  writeFileAtomic(path, "{}");
  expect(modeOf(path).toString(8)).toBe("600");
});

test("a file keeps its mode, so a config the user made private stays private", () => {
  const path = join(d, "config.json");
  writeFileSync(path, "{}");
  chmodSync(path, 0o600);
  writeFileAtomic(path, '{ "theme": "nord" }');
  expect(modeOf(path).toString(8)).toBe("600");
  chmodSync(path, 0o640);
  writeFileAtomic(path, '{ "theme": "dracula" }');
  expect(modeOf(path).toString(8)).toBe("640");
});

test("a file open to others for writing loses that: 0666 becomes 0644", () => {
  const path = join(d, "config.json");
  writeFileSync(path, "{}");
  chmodSync(path, 0o666);
  writeFileAtomic(path, "{}");
  expect(modeOf(path).toString(8)).toBe("644");
});

test("a strict umask does not take away the mode the file had", () => {
  const path = join(d, "state.json");
  writeFileSync(path, "{}");
  chmodSync(path, 0o644);
  const old = process.umask(0o077);
  try {
    writeFileAtomic(path, "{}");
  } finally {
    process.umask(old);
  }
  expect(modeOf(path).toString(8)).toBe("644");
});

test("a temp file left by a crash is replaced, and the file still ends up 0600", () => {
  const path = join(d, "config.json");
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, "old");
  chmodSync(tmp, 0o644);
  writeFileAtomic(path, "new");
  expect(modeOf(path).toString(8)).toBe("600");
  expect(readdirSync(d)).toEqual(["config.json"]);
});

test("the file's folder is made private (0700), and its parents get the usual mode", () => {
  writeFileAtomic(join(d, "a", "b", "state.json"), "{}");
  const usual = 0o777 & ~process.umask();
  expect(modeOf(join(d, "a")).toString(8)).toBe(usual.toString(8));
  expect(modeOf(join(d, "a", "b")).toString(8)).toBe("700");
});

test("a folder that was there keeps its mode", () => {
  mkdirSync(join(d, "open"));
  chmodSync(join(d, "open"), 0o755);
  writeFileAtomic(join(d, "open", "config.json"), "{}");
  expect(modeOf(join(d, "open")).toString(8)).toBe("755");
});

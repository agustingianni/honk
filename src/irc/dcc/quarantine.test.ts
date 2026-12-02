import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "../../testTempDir.ts";
import { quarantine, quarantineValue } from "./quarantine.ts";

describe("quarantine", () => {
  test("the value is Firefox's flags, the time in hex, and honk", () => {
    expect(quarantineValue(1_733_130_000_000)).toBe("0081;674d7710;honk;");
  });

  test("runs xattr with the path as an argument, never through a shell", async () => {
    const calls: string[][] = [];
    const run = async (cmd: string[]) => (calls.push(cmd), 0);
    const path = "/tmp/dl/$(rm -rf ~); x.zip";
    expect(await quarantine(path, { platform: "darwin", run })).toBeUndefined();
    expect(calls).toEqual([["/usr/bin/xattr", "-w", "com.apple.quarantine", expect.stringMatching(/^0081;[0-9a-f]+;honk;$/), path]]);
  });

  test("does nothing on Linux", async () => {
    const calls: string[][] = [];
    expect(await quarantine("/tmp/x", { platform: "linux", run: async (cmd) => (calls.push(cmd), 0) })).toBeUndefined();
    expect(calls).toEqual([]);
  });

  test("says why when xattr fails", async () => {
    expect(await quarantine("/tmp/x", { platform: "darwin", run: async () => 1 })).toBe("xattr exited with 1");
    const run = async () => {
      throw new Error("no xattr");
    };
    expect(await quarantine("/tmp/x", { platform: "darwin", run })).toBe("no xattr");
  });

  test.skipIf(process.platform !== "darwin")("marks a real file on macOS", async () => {
    const path = join(tempDir("quarantine"), "tool.zip");
    writeFileSync(path, "zip");
    expect(await quarantine(path)).toBeUndefined();
    const read = Bun.spawnSync(["/usr/bin/xattr", "-p", "com.apple.quarantine", path]);
    expect(read.stdout.toString()).toMatch(/^0081;[0-9a-f]+;honk;\n$/);
  });
});

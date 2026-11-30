/**
 * A temp folder for one test, deleted when the test ends, also when it fails:
 *
 *   test("updates an existing file", () => {
 *     const path = join(tempDir("config"), "config.json");   // /tmp/honk-config-AbC123/config.json
 *     ...
 *   });
 *
 * Call it in a test or in a beforeEach. The folder is deleted after the afterEach hooks,
 * so one that closes a database in the folder runs first.
 */
import { onTestFinished } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A new empty folder named honk-<prefix>-XXXXXX, deleted after the current test. */
export function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), `honk-${prefix}-`));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

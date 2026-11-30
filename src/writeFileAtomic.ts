import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Writes `text` to `path` through a temp file and a rename, so a reader (or a crash
 * mid-write) sees the old file or the new one, never half of one. It makes the folder.
 *
 *   writeFileAtomic("~/.local/state/honk/sts.json", text)
 *   // writes sts.json.4242.tmp, then renames it to sts.json
 *
 * The temp file is per process, so two honks never rename each other's half-written
 * file. On an error it deletes the temp file and throws: each caller decides what a
 * failed write means.
 */
export function writeFileAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

import { chmodSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Writes `text` to `path` through a temp file and a rename, so a reader, or a honk that
 * crashes mid-write, sees the old file or the new one, never half of one. There is no
 * fsync: after a power loss the file may still be cut short. It makes the folder.
 *
 *   writeFileAtomic("/home/goose/.local/state/honk/sts.json", text)
 *   // writes sts.json.4242.tmp, then renames it to sts.json
 *
 * The new file keeps the old one's mode, so a config the user made private (chmod 600)
 * stays private, but never write access for group or others: 0666 becomes 0644. A file
 * that did not exist is made 0600: the config may hold a password, and no file honk
 * writes is for other users. The file's own folder, when it makes it, is 0700, so others
 * can't list the file names either (a channel list file is named after its server). See
 * makePrivateFolder.
 *
 * With `secret`, the text holds a password, so the new file is 0600 whatever the old
 * one's mode was: /save of a server with its login (#413). On Windows the mode means
 * little, so honk does nothing extra there.
 *
 *   writeFileAtomic(configPath, text, { secret: true })   // config.json is now 0600
 *
 * The temp file is per process, so two honks never rename each other's half-written
 * file. On an error it deletes the temp file and throws: each caller decides what a
 * failed write means.
 */
export function writeFileAtomic(path: string, text: string, options: { secret?: boolean } = {}): void {
  makePrivateFolder(dirname(path));
  const tmp = `${path}.${process.pid}.tmp`;
  const mode = options.secret && process.platform !== "win32" ? 0o600 : (modeOf(path) ?? 0o600) & 0o755;
  try {
    // A new file ("wx"), made with the mode, so the text is never readable by more users
    // than it will be. A temp file a crash left behind may have a more open mode.
    rmSync(tmp, { force: true });
    writeFileSync(tmp, text, { mode, flag: "wx" });
    // The umask may have taken bits away, such as the g+w of a 0664 file.
    chmodSync(tmp, mode);
    renameSync(tmp, path);
  } catch (err) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // The write's error says more than the cleanup's.
    }
    throw err;
  }
}

/** The permission bits of the file at `path`, or undefined when there is none. */
function modeOf(path: string): number | undefined {
  try {
    return statSync(path).mode & 0o777;
  } catch {
    return undefined;
  }
}

/**
 * Makes `dir` 0700 if it does not exist yet, and its missing parents with the usual mode:
 * `--config /srv/team/irc/config.json` must not lock teammates out of /srv/team. A folder
 * that was there keeps its mode.
 */
export function makePrivateFolder(dir: string): void {
  mkdirSync(dirname(dir), { recursive: true });
  mkdirSync(dir, { recursive: true, mode: 0o700 });
}

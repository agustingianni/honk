/**
 * Where a received file goes on disk. The name comes from the sender, so honk never
 * uses it as a path:
 *
 *   safeFileName("../../.bashrc")       -> "bashrc"
 *   safeFileName("C:\\Windows\\a.exe")  -> "a.exe"
 *   safeFileName("photo\u202Egpj.exe")  -> "photogpj.exe"
 *   safeFileName("...")                 -> "download"
 *
 * Then openNewFile creates it in the download folder, never over a file that is
 * there: "notes.txt" becomes "notes (1).txt". WeeChat wrote files outside its
 * download folder when a nick in the name held a slash (WSA-2026-6), so the name holds
 * nothing but the cleaned file name, and the path is checked to stay in the folder.
 */

import { closeSync, constants, lstatSync, mkdirSync, openSync, realpathSync } from "node:fs";
import { basename, dirname, extname, join, sep } from "node:path";

/** The longest file name honk writes, in UTF-8 bytes. Most file systems allow 255. */
export const MAX_NAME_BYTES = 200;

/** The name when nothing is left of the offered one. */
const FALLBACK = "download";

/**
 * Control characters (C0, DEL, C1), format characters such as bidi overrides and
 * zero-width spaces, line and paragraph separators, and the characters that a path or
 * a shell may read as special: / \ : and NUL.
 */
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}/\\:]/gu;

/**
 * A file name from an offer, made safe to create in the download folder: the last
 * part after any / or \, with no control or format characters, no ":", no dot or
 * space at the start or end, and at most MAX_NAME_BYTES bytes, with its extension kept.
 * Never "", "." or "..".
 */
export function safeFileName(offered: string): string {
  const last = offered.split(/[/\\]/).at(-1) ?? "";
  let name = last.normalize("NFC").replace(UNSAFE, "").replace(/^[.\s]+|[.\s]+$/g, "");
  name = cutToBytes(name, MAX_NAME_BYTES);
  return name === "" ? FALLBACK : name;
}

/** `name` cut to at most `max` UTF-8 bytes, keeping its extension when it is short. */
function cutToBytes(name: string, max: number): string {
  const bytes = (s: string) => Buffer.byteLength(s, "utf8");
  if (bytes(name) <= max) return name;
  const ext = extname(name);
  const keep = bytes(ext) <= 20 ? ext : "";
  let stem = name.slice(0, name.length - keep.length);
  // By code point, so a character is never cut in two.
  const chars = [...stem];
  while (chars.length > 0 && bytes(chars.join("")) + bytes(keep) > max) chars.pop();
  stem = chars.join("").replace(/[.\s]+$/, "");
  return stem === "" ? cutToBytes(FALLBACK + keep, max) : stem + keep;
}

/**
 * The download folder, created if it is missing with mode 0700 (only you can open it),
 * as a real path with no symlink in it, so a path in it can be checked by its prefix.
 * Throws with the reason when it can't be made or is not a folder.
 */
export function downloadFolder(folder: string): string {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const real = realpathSync(folder);
  if (!lstatSync(real).isDirectory()) throw new Error(`${folder} is not a folder`);
  return real;
}

/** The most numbered names openNewFile tries: "notes (1).txt" up to "notes (999).txt". */
const MAX_TRIES = 1000;

/**
 * Creates a new file `name` (from safeFileName) in `folder` (from downloadFolder),
 * open for writing, with mode 0600. When a file of that name is there, it tries
 * "name (1).ext", "name (2).ext" and so on: it never writes over a file. O_EXCL makes
 * the create fail if anything is at the path, a symlink too, so a symlink planted in
 * the folder can't send the data elsewhere; O_NOFOLLOW is a second check.
 *
 *   openNewFile("/home/goose/Downloads/honk", "notes.txt")
 *     -> { fd: 23, path: "/home/goose/Downloads/honk/notes (1).txt" } when notes.txt exists
 */
export function openNewFile(folder: string, name: string): { fd: number; path: string } {
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
  for (let i = 0; i < MAX_TRIES; i++) {
    const candidate = i === 0 ? name : `${stem} (${i})${ext}`;
    const path = insideFolder(folder, candidate);
    try {
      return { fd: openSync(path, flags, 0o600), path };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
  throw new Error(`${MAX_TRIES} files named like ${name} are in ${folder} already`);
}

/** `folder`/`name`, after a check that it is a file right in `folder`. Throws if not. */
export function insideFolder(folder: string, name: string): string {
  const path = join(folder, name);
  if (dirname(path) !== folder || basename(path) !== name || name.includes(sep) || name === "." || name === "..") {
    throw new Error(`the name ${JSON.stringify(name)} would leave the download folder`);
  }
  return path;
}

/** Closes a file descriptor, ignoring an error: the file may be closed already. */
export function closeQuietly(fd: number): void {
  try {
    closeSync(fd);
  } catch {
    // Already closed.
  }
}

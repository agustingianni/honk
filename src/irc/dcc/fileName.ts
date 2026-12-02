/**
 * Where a received file goes on disk. The name comes from the sender, so honk never
 * uses it as a path:
 *
 *   safeFileName("../../.bashrc")       -> "bashrc"
 *   safeFileName("C:\\Windows\\a.exe")  -> "a.exe"
 *   safeFileName("photo\u202Egpj.exe")  -> "photogpj.exe"
 *   safeFileName("...")                 -> "download"
 *
 * Then openDownload creates it in the download folder, never over a file that is
 * there: "notes.txt" becomes "notes (1).txt". WeeChat wrote files outside its
 * download folder when a nick in the name held a slash (WSA-2026-6), so the name holds
 * nothing but the cleaned file name, and the path is checked to stay in the folder.
 */

import { closeSync, constants, lstatSync, mkdirSync, openSync, realpathSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, extname, join, sep } from "node:path";
import { byteLength, cutText } from "../protocol/splitter.ts";
import { quarantine } from "./quarantine.ts";

/** The longest file name honk writes, in UTF-8 bytes. Most file systems allow 255. */
export const MAX_NAME_BYTES = 200;

/** The name when nothing is left of the offered one. */
const FALLBACK = "download";

/**
 * Control characters (C0, DEL, C1), format characters such as bidi overrides and
 * zero-width spaces, line and paragraph separators, the characters that a path or a
 * shell may read as special (/ \ : and NUL), and the characters Unicode says normally
 * show nothing (Default_Ignorable_Code_Point), such as the Hangul filler U+3164, which
 * would make "\u3164.txt" look like ".txt".
 */
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}/\\:]/gu;

/**
 * A file name from an offer, made safe to create in the download folder: the last
 * part after any / or \, with no control, format or invisible characters, no ":", no
 * dot or space at the start or end, one space where it had several, no "-" at the
 * start, and at most MAX_NAME_BYTES bytes, with its extension kept. Never "", "." or "..".
 *
 *   safeFileName("-rf")                                   -> "_rf"  (else `rm *` in the folder reads it as an option)
 *   safeFileName("invoice.pdf" + " ".repeat(80) + ".exe") -> "invoice.pdf .exe"
 *   safeFileName("\uD800.txt")                            -> "\uFFFD.txt"  (half of a UTF-16 pair)
 */
export function safeFileName(offered: string): string {
  // A lone UTF-16 surrogate becomes U+FFFD here, as path.join would make it later.
  const last = offered.toWellFormed().split(/[/\\]/).at(-1) ?? "";
  let name = last
    .normalize("NFC")
    .replace(UNSAFE, "")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .replace(/^-/, "_");
  name = cutToBytes(name, MAX_NAME_BYTES);
  return name === "" ? FALLBACK : name;
}

/** `name` cut to at most `max` UTF-8 bytes on a character boundary, keeping its extension when it is short. */
function cutToBytes(name: string, max: number): string {
  if (byteLength(name) <= max) return name;
  const ext = extname(name);
  const keep = byteLength(ext) <= 20 ? ext : "";
  const stem = cutText(name.slice(0, name.length - keep.length), max - byteLength(keep)).replace(/[.\s]+$/, "");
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

/** The most numbered names openDownload tries: "notes (1).txt" up to "notes (999).txt". */
const MAX_TRIES = 1000;

/** What the data goes into until the file is complete: "notes.txt.part". */
const PART = ".part";

/** Marks a file as downloaded, as quarantine does. Resolves with why it failed, or undefined. */
export type Mark = (path: string) => Promise<string | undefined>;

/** How Download.complete ended. Both reasons are as part of a sentence: "EACCES". */
export interface Completed {
  /** Why the rename failed. Both files are gone then. */
  error?: string;
  /** Why the mark failed, or undefined. A file saved unmarked is not checked by macOS. */
  markError: string | undefined;
}

/** A file being received: the data goes into `part`, which becomes `path` once complete. */
export interface Download {
  /** Open for writing, on `part`. */
  fd: number;
  /** The final name: an empty file honk made, so the name is honk's until the rename. */
  path: string;
  /** `path` + ".part". */
  part: string;
  /** Deletes both files, for a transfer that failed. Never throws. */
  discard(): void;
  /** Waits for the mark, then renames `part` to `path`. Deletes both files if the rename fails. */
  complete(): Promise<Completed>;
}

/**
 * Creates the files of a download named `name` (from safeFileName) in `folder` (from
 * downloadFolder), both new and with mode 0600:
 *
 *   openDownload("/home/goose/Downloads/honk", "notes.txt")
 *     -> notes.txt        empty, keeps the name, so the rename at the end overwrites nothing of yours
 *        notes.txt.part   open for writing: the data goes here
 *
 * A crash leaves "notes.txt.part", never a half file under the real name. When either
 * name is taken, it tries "notes (1).txt", "notes (2).txt" and so on: it never writes
 * over a file. O_EXCL makes each create fail if anything is at the path, a symlink too,
 * so a symlink planted in the folder can't send the data elsewhere; O_NOFOLLOW is a
 * second check.
 *
 * `mark` (quarantine by default; tests pass their own) marks the .part before any byte
 * comes, so a .part that a crash leaves is marked too.
 */
export function openDownload(folder: string, name: string, mark: Mark = quarantine): Download {
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
  const create = (path: string): number | undefined => {
    try {
      return openSync(path, flags, 0o600);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") return undefined;
      throw err;
    }
  };
  for (let i = 0; i < MAX_TRIES; i++) {
    const candidate = i === 0 ? name : `${stem} (${i})${ext}`;
    const path = insideFolder(folder, candidate);
    const part = insideFolder(folder, candidate + PART);
    const placeholder = create(path);
    if (placeholder === undefined) continue;
    closeQuietly(placeholder);
    let fd: number | undefined;
    try {
      fd = create(part);
    } finally {
      // A .part that a crash left keeps this name taken: try the next one.
      if (fd === undefined) rmSync(path, { force: true });
    }
    if (fd !== undefined) return download(fd, path, part, mark(part));
  }
  throw new Error(`${MAX_TRIES} files named like ${name} are in ${folder} already`);
}

/** The Download of the files openDownload made. `marked` is the mark of `part`, on its way. */
function download(fd: number, path: string, part: string, marked: Promise<string | undefined>): Download {
  const discard = () => {
    for (const p of [part, path]) {
      try {
        rmSync(p, { force: true });
      } catch {
        // Something else is at the path now, such as a folder: leave it.
      }
    }
  };
  return {
    fd,
    path,
    part,
    discard,
    async complete() {
      // A rename keeps the mark, but xattr on a .part that is gone already would fail.
      const markError = await marked;
      try {
        renameSync(part, path);
      } catch (err) {
        discard();
        return { error: (err as NodeJS.ErrnoException).code ?? (err as Error).message, markError };
      }
      return { markError };
    },
  };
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

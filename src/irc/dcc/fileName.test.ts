import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync, writeSync, closeSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "../../testTempDir.ts";
import { downloadFolder, insideFolder, MAX_NAME_BYTES, openDownload, safeFileName } from "./fileName.ts";

/** No quarantine mark: these tests look at the files only. */
const NO_MARK = async () => undefined;

describe("safeFileName", () => {
  test("a path traversal name keeps only its last part, with no leading dot", () => {
    expect(safeFileName("../../.bashrc")).toBe("bashrc");
    expect(safeFileName("/etc/passwd")).toBe("passwd");
    expect(safeFileName("..\\..\\Windows\\a.exe")).toBe("a.exe");
    expect(safeFileName("C:\\a.exe")).toBe("a.exe");
    expect(safeFileName("notes/")).toBe("download");
    expect(safeFileName("..")).toBe("download");
    expect(safeFileName(".")).toBe("download");
    expect(safeFileName("...")).toBe("download");
    expect(safeFileName("")).toBe("download");
  });

  test("control, bidi and zero-width characters, and colons, are removed", () => {
    expect(safeFileName("a\x1b]52;c;x\x07.txt")).toBe("a]52;c;x.txt");
    expect(safeFileName("photo\u202Egpj.exe")).toBe("photogpj.exe");
    expect(safeFileName("in\u200Bvisible.txt")).toBe("invisible.txt");
    expect(safeFileName("line\nbreak\r.txt")).toBe("linebreak.txt");
    expect(safeFileName("nul\x00.txt")).toBe("nul.txt");
    expect(safeFileName("a:b.txt")).toBe("ab.txt");
    expect(safeFileName("\u0085c1.txt")).toBe("c1.txt");
  });

  test("invisible characters go, and runs of spaces become one, so nothing hides the extension", () => {
    expect(safeFileName("\u3164.txt")).toBe("txt");
    expect(safeFileName("a\u3164b\u115F\u034F.txt")).toBe("ab.txt");
    expect(safeFileName("x.ex\u00ADe")).toBe("x.exe");
    expect(safeFileName(`invoice.pdf${" ".repeat(80)}.exe`)).toBe("invoice.pdf .exe");
    expect(safeFileName("a \u00A0\u2003 b.txt")).toBe("a b.txt");
  });

  test("a name that starts with - gets _, so a command run on the folder can't read it as an option", () => {
    expect(safeFileName("-rf")).toBe("_rf");
    expect(safeFileName("--delete")).toBe("_-delete");
    expect(safeFileName(" .-rf")).toBe("_rf");
    expect(safeFileName("a-b.txt")).toBe("a-b.txt");
  });

  test("half of a UTF-16 pair becomes U+FFFD, so the file can be saved", () => {
    expect(safeFileName("\uD800.txt")).toBe("\uFFFD.txt");
    const folder = downloadFolder(tempDir("dcc"));
    const { fd, path } = openDownload(folder, safeFileName("\uD800.txt"), NO_MARK);
    closeSync(fd);
    expect(path).toBe(join(folder, "\uFFFD.txt"));
  });

  test("dots and spaces at the ends go, other characters stay", () => {
    expect(safeFileName("  notes.txt. ")).toBe("notes.txt");
    expect(safeFileName("my notes (v2).tar.gz")).toBe("my notes (v2).tar.gz");
    expect(safeFileName("café.txt")).toBe("café.txt");
  });

  test("a long name is cut to the byte limit, keeping its extension and whole characters", () => {
    const name = safeFileName(`${"é".repeat(300)}.txt`);
    expect(Buffer.byteLength(name)).toBeLessThanOrEqual(MAX_NAME_BYTES);
    expect(name.endsWith("é.txt")).toBe(true);
    expect(safeFileName("a".repeat(1000))).toHaveLength(MAX_NAME_BYTES);
  });
});

describe("the download folder", () => {
  test("is created with mode 0700", () => {
    const folder = join(tempDir("dcc"), "Downloads", "honk");
    expect(downloadFolder(folder)).toBe(downloadFolder(folder));
    expect(statSync(folder).mode & 0o777).toBe(0o700);
  });

  test("a file is created with mode 0600, and never over an existing file", () => {
    const folder = downloadFolder(tempDir("dcc"));
    writeFileSync(join(folder, "notes.txt"), "keep me");
    writeFileSync(join(folder, "notes (1).txt"), "keep me too");
    const { fd, path, part } = openDownload(folder, "notes.txt", NO_MARK);
    writeSync(fd, "new");
    closeSync(fd);
    expect(path).toBe(join(folder, "notes (2).txt"));
    expect(part).toBe(join(folder, "notes (2).txt.part"));
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(part).mode & 0o777).toBe(0o600);
    // The data is in the .part; the final name is an empty file that keeps the name.
    expect(readFileSync(part, "utf8")).toBe("new");
    expect(readFileSync(path, "utf8")).toBe("");
    expect(readFileSync(join(folder, "notes.txt"), "utf8")).toBe("keep me");
    expect(readFileSync(join(folder, "notes (1).txt"), "utf8")).toBe("keep me too");
  });

  test("a symlink in the folder is never followed: the file gets another name", () => {
    const outside = tempDir("dcc-outside");
    const folder = downloadFolder(tempDir("dcc"));
    const target = join(outside, "victim.txt");
    symlinkSync(target, join(folder, "notes.txt"));
    const { fd, path } = openDownload(folder, "notes.txt", NO_MARK);
    closeSync(fd);
    expect(path).toBe(join(folder, "notes (1).txt"));
    expect(existsSync(target)).toBe(false);
    expect(readdirSync(outside)).toEqual([]);
  });

  test("a .part that a crash left keeps its name taken, and is never written over", () => {
    const folder = downloadFolder(tempDir("dcc"));
    writeFileSync(join(folder, "movie.mkv.part"), "half of an old movie");
    const { fd, path, part } = openDownload(folder, "movie.mkv", NO_MARK);
    closeSync(fd);
    expect(path).toBe(join(folder, "movie (1).mkv"));
    expect(part).toBe(join(folder, "movie (1).mkv.part"));
    expect(readFileSync(join(folder, "movie.mkv.part"), "utf8")).toBe("half of an old movie");
    // The empty file it made for the taken name is gone again.
    expect(existsSync(join(folder, "movie.mkv"))).toBe(false);
  });

  test("a symlink named like the .part is never followed", () => {
    const outside = tempDir("dcc-outside");
    const folder = downloadFolder(tempDir("dcc"));
    symlinkSync(join(outside, "victim.txt"), join(folder, "notes.txt.part"));
    const { fd, part } = openDownload(folder, "notes.txt", NO_MARK);
    closeSync(fd);
    expect(part).toBe(join(folder, "notes (1).txt.part"));
    expect(readdirSync(outside)).toEqual([]);
  });

  test("a name that would leave the folder is refused", () => {
    const folder = downloadFolder(tempDir("dcc"));
    expect(() => insideFolder(folder, "../x")).toThrow("would leave the download folder");
    expect(() => insideFolder(folder, "a/b")).toThrow();
    expect(() => insideFolder(folder, "..")).toThrow();
    expect(insideFolder(folder, "ok.txt")).toBe(join(folder, "ok.txt"));
  });
});

import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cellWidth } from "./display.ts";
import { ASCII_GLYPHS, UNICODE_GLYPHS, wantsAscii } from "./glyphs.ts";

test("only glyphs.ts in src/ui and src/App.tsx holds characters outside ASCII", () => {
  // New symbols go through glyphs.ts, so --ascii covers them. Tests may hold
  // any text, since they check how honk shows text from other people, and
  // comments may hold examples such as "日本".
  const files = readdirSync(import.meta.dir)
    .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && name !== "glyphs.ts")
    .map((name) => `src/ui/${name}`);
  const found: string[] = [];
  for (const file of [...files, "src/App.tsx"]) {
    let inBlockComment = false;
    readFileSync(join(import.meta.dir, "../..", file), "utf-8")
      .split("\n")
      .forEach((line, i) => {
        const trimmed = line.trim();
        if (trimmed.startsWith("/*")) inBlockComment = true;
        const comment = inBlockComment || trimmed.startsWith("//");
        if (inBlockComment && trimmed.endsWith("*/")) inBlockComment = false;
        if (!comment && /[^\x00-\x7f]/.test(line)) found.push(`${file}:${i + 1}: ${trimmed}`);
      });
  }
  expect(found).toEqual([]);
});

test("the ASCII set is ASCII, and draws no scrollbar", () => {
  const { border, frame, scrollbar, ...symbols } = ASCII_GLYPHS;
  for (const glyph of [...Object.values(symbols), ...Object.values(border!), ...Object.values(frame)]) {
    expect(glyph).toMatch(/^[\x20-\x7e]+$/);
  }
  expect(scrollbar).toBe(false);
});

test("the symbols the layout counts as 1 cell are 1 cell in both sets", () => {
  // The status dot, the selected row mark, the rule, and the pin and close marks are
  // each 1 cell wide. The pin and close marks with their spaces fit in the room of an
  // unread count.
  for (const key of ["statusOn", "statusError", "statusConnecting", "statusOff", "selectedRow", "rule", "close", "pinned", "unpinned"] as const) {
    expect(cellWidth(ASCII_GLYPHS[key])).toBe(1);
    expect(cellWidth(UNICODE_GLYPHS[key])).toBe(1);
  }
});

test("the config decides when it is set", () => {
  const utf8 = { TERM: "xterm-256color", LANG: "en_US.UTF-8" };
  expect(wantsAscii(true, utf8)).toBe(true);
  expect(wantsAscii(false, { TERM: "dumb" })).toBe(false);
  expect(wantsAscii(undefined, utf8)).toBe(false);
});

test("ASCII is on by itself for a dumb terminal or the Linux console", () => {
  expect(wantsAscii(undefined, { TERM: "dumb", LANG: "en_US.UTF-8" })).toBe(true);
  expect(wantsAscii(undefined, { TERM: "linux", LANG: "en_US.UTF-8" })).toBe(true);
});

test("the locale does not turn ASCII on", () => {
  expect(wantsAscii(undefined, { TERM: "xterm-256color" })).toBe(false);
  expect(wantsAscii(undefined, { TERM: "xterm-256color", LC_ALL: "C" })).toBe(false);
});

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

/** The lines of `source` that set a border prop by hand, on its own line or in a one-line tag. */
function borderSetByHand(source: string): number[] {
  const prop = String.raw`(border|borderStyle|customBorderChars)(?=[=\s>/]|$)`;
  const byHand = new RegExp(String.raw`^\s*${prop}|<[a-z]\w*\b[^>\n]*\s${prop}`);
  return source.split("\n").flatMap((line, i) => (byHand.test(line) ? [i + 1] : []));
}

test("borderSetByHand finds a border prop, not the word border in other text", () => {
  expect(borderSetByHand(`<box\n  width={3}\n  border\n  borderColor={c}\n>`)).toEqual([3]);
  expect(borderSetByHand(`<box\n  {...borderProps("rounded")}\n  borderStyle="double"\n>`)).toEqual([3]);
  expect(borderSetByHand(`<box\n  customBorderChars={glyphs.border}\n>`)).toEqual([2]);
  expect(borderSetByHand(`<box flexGrow={1} border={["left"]} borderColor={c} />`)).toEqual([1]);
  expect(borderSetByHand(`<box\n  {...borderProps("rounded")}\n  borderColor={c}\n>`)).toEqual([]);
  expect(borderSetByHand(`  // Inside the border and the padding.\n  const border = 2;\n<text>a border</text>`)).toEqual([]);
});

test("every bordered box in src/ui spreads borderProps, so ASCII mode draws ASCII borders", () => {
  const found: string[] = [];
  for (const path of new Bun.Glob("**/*.tsx").scanSync(import.meta.dir)) {
    if (path.endsWith(".test.tsx")) continue;
    for (const line of borderSetByHand(readFileSync(join(import.meta.dir, path), "utf-8"))) found.push(`${path}:${line}`);
  }
  expect(found).toEqual([]);
});

// applyGlyphs and applyTheme change glyphs and theme in place, after the modules load
// (at startup, and at /reload). A module-level copy of a field keeps the old value:
// `const ARROW = ` ${glyphs.prompt} `` drew the Unicode prompt with "ascii": true.
test("no module copies a glyph or a theme color when it loads", () => {
  const found: string[] = [];
  const src = join(import.meta.dir, "..");
  for (const path of new Bun.Glob("**/*.{ts,tsx}").scanSync(src)) {
    if (/\.test\.tsx?$/.test(path)) continue;
    readFileSync(join(src, path), "utf-8")
      .split("\n")
      .forEach((line, i) => {
        if (/^(export )?(const|let) .*\b(glyphs|theme)\.[a-zA-Z]/.test(line)) found.push(`${path}:${i + 1}: ${line}`);
      });
  }
  expect(found).toEqual([]);
});

test("the ASCII set is ASCII, and draws no scrollbar and no emoji", () => {
  const { border, frame, scrollbar, emoji, ...symbols } = ASCII_GLYPHS;
  for (const glyph of [...Object.values(symbols), ...Object.values(border!), ...Object.values(frame)]) {
    expect(glyph).toMatch(/^[\x20-\x7e]+$/);
  }
  expect(scrollbar).toBe(false);
  expect(emoji).toBe(false);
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

test("no glyph can turn into a color emoji", () => {
  // A symbol with the Emoji property, such as the bot gear "⚙", is a one-cell glyph by
  // default, but a font without that glyph draws the color emoji, two cells wide, over
  // the next cell (seen with a Rex client on a small display). U+FE0E after it asks for
  // the plain glyph. A symbol that is an emoji by default must not be a glyph at all.
  const risky: string[] = [];
  const strings = (v: unknown): string[] =>
    typeof v === "string" ? [v] : v && typeof v === "object" ? Object.values(v).flatMap(strings) : [];
  for (const [name, value] of Object.entries(UNICODE_GLYPHS)) {
    for (const s of strings(value)) {
      const chars = [...s];
      chars.forEach((ch, i) => {
        if (/[\x00-\x7f]/.test(ch) || !/\p{Emoji}/u.test(ch)) return;
        if (/\p{Emoji_Presentation}/u.test(ch) || chars[i + 1] !== "\uFE0E") risky.push(`${name}: ${ch}`);
      });
    }
  }
  expect(risky).toEqual([]);
});

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { emulatorLeaks, fuzzArgs, fuzzOnce, leaks } from "../dev/terminalFuzz.ts";

/**
 * Remote text never reaches the terminal as a control sequence (SECURITY.md). These run
 * the real honk in a pty; `bun dev/terminalFuzz.ts` runs many more seeds.
 */

test("the leak check finds each kind of leak, and passes honk's own output", () => {
  expect(leaks("a\x1b]52;c;ZQX=\x07b")).toHaveLength(1);
  expect(leaks("\x1b[7777n")).toHaveLength(1);
  expect(leaks("a\x1bcb")).toHaveLength(1);
  expect(leaks("\x1b]9;hi \x1b[31m ZQX\x07")).toHaveLength(1);
  expect(leaks("bell\x07here")).toHaveLength(1);
  expect(leaks("c1\u009bhere")).toHaveLength(1);
  expect(leaks("back\x08space")).toHaveLength(1);
  expect(leaks("bare\rcr")).toHaveLength(1);
  // OSC 99 in base64: "body ZQX" ESC "]52;c;x" BEL, which the terminal decodes for the desktop.
  expect(leaks("\x1b]99;i=1:p=body:e=1:d=1;Ym9keSBaUVgbXTUyO2M7eAc=\x1b\\")).toHaveLength(1);
  expect(leaks("\x1b[31mhi\x1b[0m\r\n\x1b]9;ZQX said hi\x07\x1bP+q4d\x1b\\")).toEqual([]);
  // honk's own title may hold a name from the network, but only in its shape and without controls.
  expect(leaks("\x1b]0;(2) #ZQX - honk\x07\x1b]0;\x07")).toEqual([]);
  expect(leaks("\x1b]0;ZQX\x07")).toHaveLength(1);
  expect(leaks("\x1b]0;#ZQX\x01 - honk\x07")).toHaveLength(1);
});

test("a real terminal (xterm.js) finds a clipboard write, a title and a reply honk did not ask for", async () => {
  const found = await emulatorLeaks(["a\x1b]52;c;aGk=\x07b", "\x1b]0;evil\x07", "\x1b[7;9H\x1b[6n"]);
  expect(found.map((l) => l.what)).toEqual(["a clipboard write", "a window title", "a reply the terminal would type into honk"]);
  expect(found[2]!.sequence).toBe("\x1b[7;9R");
  // The title honk sets itself is no leak.
  expect(await emulatorLeaks(["\x1b]0;(1) #rust - honk\x07"])).toEqual([]);
}, 30_000);

test("honk's own cursor position questions are no leak on any row, but one more is", async () => {
  // What OpenTUI writes as it starts: one question at the cursor, then two on row 2.
  const start = "\x1b[?2031h\x1b[>0q\x1b[6n\x1b[?1049h\x1b[2H\x1b]66;w=1; \x1b\\\x1b[6n\x1b[2H\x1b]66;s=2; \x1b\\\x1b[6n";
  // A line printed before the TUI moves the first answer to row 2.
  expect(await emulatorLeaks(["a warning\r\n" + start])).toEqual([]);
  expect(await emulatorLeaks(["a warning\r\n" + start + "\x1b[5;5H\x1b[6n"])).toEqual([
    { what: "a reply the terminal would type into honk", sequence: "\x1b[5;5R" },
  ]);
}, 30_000);

test("hostile text from a server, in every field honk shows, never reaches the terminal as control", async () => {
  const r = await fuzzOnce(7, "osc99", 80);
  expect(r.leaks).toEqual([]);
  // The run drew hostile text and sent notifications, so it proves something. The count
  // is how often the marker was drawn, which depends on the machine's speed: a slow
  // machine draws several lines in one frame. A fast Mac counts 427, CI as few as 60.
  expect(r.shown).toBeGreaterThan(20);
  expect(r.notifications).toBeGreaterThan(0);
}, 60_000);

test("a hostile link or option on the command line is printed without its controls", async () => {
  const r = await fuzzArgs(3, 12);
  expect(r.leaks).toEqual([]);
  expect(r.shown).toBeGreaterThan(0);
}, 60_000);

test("honk prints only through say and sayError, which remove control characters", () => {
  const raw = /\bconsole\.(?:log|error|warn|info|debug)\(|process\.std(?:out|err)\.write\(|\bwriteSync\(\s*[12]\s*,/;
  // terminalTitle.ts writes only the two fixed sequences of the title stack,
  // programStatus.ts only the fixed OSC 7501 clear, and bell.ts only BEL.
  const allowed = new Set(["src/safeText.ts", "src/terminalTitle.ts", "src/programStatus.ts", "src/bell.ts"]);
  const found: string[] = [];
  const root = join(import.meta.dir, "..");
  for (const path of new Bun.Glob("src/**/*.{ts,tsx}").scanSync(root)) {
    if (/\.test\.tsx?$/.test(path) || allowed.has(path)) continue;
    const lines = readFileSync(join(root, path), "utf8").split("\n");
    lines.forEach((line, i) => {
      if (raw.test(line) && !/^\s*(?:\*|\/\/)/.test(line)) found.push(`${path}:${i + 1}`);
    });
  }
  expect(found).toEqual([]);
});

test("no source file holds a raw control or bidi character: write them as escapes (Trojan Source)", () => {
  const raw = /(?![\t\n\r])[\p{Cc}\p{Bidi_Control}]/u;
  const root = join(import.meta.dir, "..");
  const found: string[] = [];
  for (const path of new Bun.Glob("{src,dev,scripts}/**/*.{ts,tsx}").scanSync(root)) {
    readFileSync(join(root, path), "utf8")
      .split("\n")
      .forEach((line, i) => raw.test(line) && found.push(`${path}:${i + 1}`));
  }
  expect(found).toEqual([]);
});

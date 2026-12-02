import { expect, test } from "bun:test";
import { LOOK_ALIKE, nickColor, serverColors, theme } from "./theme.ts";
import { colorDistance } from "./themes/scheme.ts";

test("one nick gets one color however the server spells its case", () => {
  expect(nickColor("Alice^")).toBe(nickColor("alice~"));
  expect(nickColor("[m]Bob")).toBe(nickColor("{M}bob"));
  expect(nickColor("Ärger")).toBe(nickColor("ärger"));
});

/** A name whose nick color `fits` the nick color of `name`. */
function nameWith(name: string, fits: (color: string, other: string) => boolean): string {
  for (let i = 0; i < 10_000; i++) if (fits(nickColor(`s${i}`), nickColor(name))) return `s${i}`;
  throw new Error(`no name fits next to ${name}`);
}

const looksAlike = (a: string, b: string) => colorDistance(a, b) < LOOK_ALIKE;

test("a server gets the color of its name as a nick, when no server above has one like it", () => {
  const other = nameWith("libera", (c, l) => !looksAlike(c, l));
  expect(serverColors(["libera", other])).toEqual([nickColor("libera"), nickColor(other)]);
});

test("a server whose color a server above has takes one that looks different", () => {
  const same = nameWith("libera", (c, l) => c === l);
  const [first, second] = serverColors(["libera", same]);
  expect(first).toBe(nickColor("libera"));
  expect(looksAlike(first!, second!)).toBe(false);
});

test("a server whose color only looks like the one of a server above takes another", () => {
  // Two teals, #4fd6be and #73daca, in the default theme.
  const alike = nameWith("libera", (c, l) => c !== l && looksAlike(c, l));
  const [first, second] = serverColors(["libera", alike]);
  expect(looksAlike(first!, second!)).toBe(false);
});

test("the default theme's example: libera.chat, OFTC and work get three colors that look different", () => {
  expect(looksAlike(nickColor("OFTC"), nickColor("work"))).toBe(true);
  const [libera, oftc, work] = serverColors(["libera.chat", "OFTC", "work"]);
  expect(oftc).toBe(nickColor("OFTC"));
  expect(looksAlike(oftc!, work!)).toBe(false);
  expect(looksAlike(libera!, work!)).toBe(false);
});

test("with more servers than colors, every server still gets a color", () => {
  const names = Array.from({ length: theme.nickPalette.length + 2 }, (_, i) => `net${i}`);
  const colors = serverColors(names);
  expect(colors).toHaveLength(names.length);
  expect(colors.every((c) => theme.nickPalette.includes(c))).toBe(true);
  // A color repeats only once all of them are in use.
  expect(new Set(colors.slice(0, theme.nickPalette.length)).size).toBe(theme.nickPalette.length);
});

test("colorDistance: the same color is 0, look-alikes are close, different hues are far", () => {
  expect(colorDistance("#4fd6be", "#4fd6be")).toBe(0);
  expect(colorDistance("#4fd6be", "#73daca")).toBeLessThan(LOOK_ALIKE);
  expect(colorDistance("#7aa2f7", "#e0af68")).toBeGreaterThan(LOOK_ALIKE);
});

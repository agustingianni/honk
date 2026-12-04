import { expect, test } from "bun:test";
import { withoutControls, withoutEscapes } from "./safeText.ts";

const long = "x".repeat(600);

test.each([
  ["a CSI goes whole", "\x1b[31mred\x1b[0m", "red"],
  ["a CSI with an intermediate byte goes whole", "a\x1b[2 qb\x1b[!pc", "abc"],
  ["the C1 form of CSI goes whole", "a\u009b31mb", "ab"],
  ["the first byte that can end a CSI ends it", "\x1b[hello", "ello"],
  ["a bracket with no ESC stays", "a [lone bracket", "a [lone bracket"],
  ["an OSC ended by BEL goes whole", "\x1b]8;;https://evil.example\x07link", "link"],
  ["an OSC 52 at the end goes whole", "Invalid port: \x1b]52;c;aGk=\x07", "Invalid port: "],
  ["an OSC ended by U+009C or ESC \\ goes whole", "a\x1b]0;t\u009cb\x1b]0;t\x1b\\c", "abc"],
  ["the C1 form of OSC goes whole", "a\u009d0;title\x07b", "ab"],
  ["an OSC with no end keeps its body", "\x1b]52;c;aGk= never ended", "]52;c;aGk= never ended"],
  ["DCS, SOS, PM and APC go whole", "a\x1bP+q4d\x1b\\b\x1bXs\x1b\\c\x1b^pm\u009cd\x1b_Gf=1\x1b\\e", "abcde"],
  ["the C1 forms of DCS, SOS, PM and APC go whole", "a\u0090d\u009cb\u0098s\u009cc\u009ep\u009cd\u009fa\u009ce", "abcde"],
  ["BEL does not end a DCS, so its body stays", "\x1bPbody\x07 rest", "Pbody rest"],
  ["ESC and one byte go", "a\x1bcb", "ab"],
  ["ESC, intermediate bytes and a final byte go", "\x1b(B\x1b[mhi\x1b#8\x1b Fo", "hio"],
  ["a lone ESC at the end goes", "ends with ESC\x1b", "ends with ESC"],
  ["an OSC ended within the limit goes whole", `\x1b]0;${"x".repeat(500)}\x07 rest`, " rest"],
  ["an OSC ended past the limit keeps its body", `\x1b]0;${long}\x07 rest`, `]0;${long} rest`],
  ["a DCS ended past the limit keeps its body", `\x1bP${long}\x1b\\ rest`, `P${long} rest`],
])("withoutControls: %s", (_, text, clean) => {
  expect(withoutControls(text)).toBe(clean);
});

test("withoutEscapes removes whole escape sequences and keeps other control characters", () => {
  expect(withoutEscapes("\x1b[1mhi\x1b[0m \x0304red\x1b")).toBe("hi \x0304red\x1b");
});

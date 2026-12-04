import { expect, test } from "bun:test";
import { withoutControls } from "./safeText.ts";

test("withoutControls removes a whole CSI sequence", () => {
  expect(withoutControls("\x1b[31mred\x1b[0m")).toBe("red");
});

test("withoutControls removes a whole OSC sequence ended by BEL", () => {
  expect(withoutControls("\x1b]8;;https://evil.example\x07link")).toBe("link");
  expect(withoutControls("Invalid port: \x1b]52;c;aGk=\x07")).toBe("Invalid port: ");
});

test("withoutControls keeps the body of a sequence with no end", () => {
  expect(withoutControls("\x1b]52;c;aGk= never ended")).toBe("]52;c;aGk= never ended");
});

test("withoutControls removes ESC and the one byte after it", () => {
  expect(withoutControls("a\x1bcb")).toBe("ab");
  expect(withoutControls("ends with ESC\x1b")).toBe("ends with ESC");
});

test("withoutControls removes DCS, SOS, PM and APC up to ESC \\ or U+009C", () => {
  expect(withoutControls("a\x1bP+q4d\x1b\\b")).toBe("ab");
  expect(withoutControls("a\x1bXsos\x1b\\b")).toBe("ab");
  expect(withoutControls("a\x1b^pm\x9cb")).toBe("ab");
  expect(withoutControls("a\x1b_Gf=100;AAAA\x1b\\b")).toBe("ab");
  expect(withoutControls("a\u0090dcs\u009cb\u0098sos\u009cc\u009epm\u009cd\u009fapc\u009ce")).toBe("abcde");
});

test("withoutControls keeps the body of a DCS that BEL does not end", () => {
  expect(withoutControls("\x1bPbody\x07 rest")).toBe("Pbody rest");
});

test("withoutControls removes the C1 forms of CSI and OSC", () => {
  expect(withoutControls("a\u009b31mb")).toBe("ab");
  expect(withoutControls("a\u009d0;title\x07b")).toBe("ab");
});

test("withoutControls ends an OSC at U+009C or ESC \\", () => {
  expect(withoutControls("a\x1b]0;title\u009cb")).toBe("ab");
  expect(withoutControls("a\x1b]0;title\x1b\\b")).toBe("ab");
});

test("withoutControls removes a CSI with an intermediate byte", () => {
  expect(withoutControls("a\x1b[2 qb")).toBe("ab");
  expect(withoutControls("a\x1b[!pb")).toBe("ab");
});

test("withoutControls reads the first byte that can end a CSI as its end", () => {
  expect(withoutControls("\x1b[hello")).toBe("ello");
  expect(withoutControls("a [lone bracket")).toBe("a [lone bracket");
});

test("withoutControls keeps a body longer than the limit, as if the sequence had no end", () => {
  const long = "x".repeat(600);
  expect(withoutControls(`\x1b]0;${long}\x07 rest`)).toBe(`]0;${long} rest`);
  expect(withoutControls(`\x1bP${long}\x1b\\ rest`)).toBe(`P${long} rest`);
  expect(withoutControls(`\x1b]0;${"x".repeat(500)}\x07 rest`)).toBe(" rest");
});

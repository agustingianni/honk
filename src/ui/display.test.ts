import { afterEach, describe, expect, test } from "bun:test";
import { borderProps, cellWidth, indexAtCell, marksMention, setWidthMethod, statusIndicator, truncate, unreadBadge, wrappedRows } from "./display.ts";
import { applyGlyphs, ASCII_GLYPHS } from "./glyphs.ts";

const FAMILY = "👨‍👩‍👧‍👦";

afterEach(() => {
  setWidthMethod("unicode");
  applyGlyphs(false);
});

test("truncate leaves a string that fits alone", () => {
  expect(truncate("fern", 12)).toBe("fern");
  expect(truncate("#日本語", 7)).toBe("#日本語");
});

test("truncate counts terminal cells, not code units", () => {
  // 4 code units, 8 cells: it does not fit in 6 cells.
  expect(truncate("田中さん", 6)).toBe("田中…");
  expect(cellWidth(truncate("田中さん", 6))).toBe(5);
  expect(truncate("abcdefgh", 6)).toBe("abcde…");
});

test("truncate never cuts an emoji in half", () => {
  expect(truncate("👍🏽👍🏽👍🏽", 4)).toBe("👍🏽…");
  expect(truncate("🇯🇵🇯🇵🇯🇵", 5)).toBe("🇯🇵🇯🇵…");
});

test("truncate gives nothing for no room, and only the ellipsis for one cell", () => {
  expect(truncate("fern", 0)).toBe("");
  expect(truncate("fern", -3)).toBe("");
  expect(truncate("fern", 1)).toBe("…");
});

test("with --ascii, truncate leaves room for the 3 cells of ...", () => {
  applyGlyphs(true);
  expect(truncate("abcdefgh", 6)).toBe("abc...");
  expect(truncate("abcdef", 6)).toBe("abcdef");
  expect(truncate("田中さん", 6)).toBe("田...");
  // 8 cells: the emoji takes 2.
  expect(truncate(`ab${FAMILY}cdef`, 7)).toBe(`ab${FAMILY}...`);
  expect(truncate(`ab${FAMILY}cdef`, 6)).toBe("ab...");
  expect(truncate(`ab${FAMILY}cdef`, 4)).toBe("a...");
});

test("truncate gives the part of the marker that fits when the whole one does not", () => {
  applyGlyphs(true);
  expect(truncate("fern", 1)).toBe(".");
  expect(truncate("fernando", 2)).toBe("..");
  expect(truncate("fernando", 3)).toBe("...");
  expect(truncate("田中さん", 2)).toBe("..");
});

test("a ZWJ emoji takes 2 cells with the unicode method", () => {
  expect(cellWidth(FAMILY)).toBe(2);
  expect(truncate(`ab${FAMILY}cd`, 6)).toBe(`ab${FAMILY}cd`);
  expect(truncate(`ab${FAMILY}cd`, 5)).toBe(`ab${FAMILY}…`);
});

test("a ZWJ emoji takes 8 cells with the wcwidth method", () => {
  expect(setWidthMethod("wcwidth")).toBe(true);
  expect(cellWidth(FAMILY)).toBe(8);
  expect(cellWidth("❤️")).toBe(1);
  expect(cellWidth("田中")).toBe(4);
  // The emoji does not fit in the 3 cells left before the ellipsis.
  expect(truncate(`ab${FAMILY}cd`, 6)).toBe("ab…");
});

test("setWidthMethod says whether the method changed", () => {
  expect(setWidthMethod("unicode")).toBe(false);
  expect(setWidthMethod("wcwidth")).toBe(true);
  expect(setWidthMethod("wcwidth")).toBe(false);
});

test("control characters take no cells, as <text> hides them", () => {
  expect(cellWidth("a\x01b")).toBe(2);
  expect(cellWidth("a\x9bb")).toBe(2);
});

test("a tab takes 2 cells, as <text> draws it", () => {
  expect(cellWidth("a\tb")).toBe(4);
  expect(truncate("rules:\tbe nice", 9)).toBe("rules:\t…");
});

test("indexAtCell finds the character that covers a cell", () => {
  expect(indexAtCell("abc", 1)).toBe(1);
  expect(indexAtCell("abc", 3)).toBe(-1);
  // Each of these takes 2 cells.
  expect([0, 1, 2, 3, 4].map((col) => indexAtCell("日本a", col))).toEqual([0, 0, 1, 1, 2]);
  // The family emoji is 11 code units and 2 cells.
  expect(indexAtCell(`${FAMILY}x`, 2)).toBe(FAMILY.length);
});

test("a buffer's badge is its count with a space on each side, or ! for a mention with no count", () => {
  expect(unreadBadge(3, false)).toBe(" 3 ");
  expect(unreadBadge(3, true)).toBe(" 3 ");
  expect(unreadBadge(150, false)).toBe(" 99+ ");
  expect(unreadBadge(150, true)).toBe(" 99+ ");
  // A mention with no unread line, such as a kick of you.
  expect(unreadBadge(0, true)).toBe(" ! ");
  expect(unreadBadge(0, false)).toBe("");
});

test("a mention is marked in a channel; in a DM only when it has no unread line", () => {
  expect(marksMention({ kind: "channel", hasMention: true, unread: 3 })).toBe(true);
  expect(marksMention({ kind: "dm", hasMention: true, unread: 3 })).toBe(false);
  expect(marksMention({ kind: "dm", hasMention: true, unread: 0 })).toBe(true);
  expect(marksMention({ kind: "channel", hasMention: false, unread: 3 })).toBe(false);
});

test("a server honk stopped retrying has its own glyph, not only another color", () => {
  // Color alone does not tell "error" from "connected" (WCAG 1.4.1).
  for (const ascii of [false, true]) {
    applyGlyphs(ascii);
    expect(statusIndicator("error").glyph).not.toBe(statusIndicator("connected").glyph);
  }
  applyGlyphs(false);
  expect(statusIndicator("error").glyph).toBe("\u2298");
  applyGlyphs(true);
  expect(statusIndicator("error").glyph).toBe("!");
});

test("borderProps draws the style's lines, or ASCII ones in ASCII mode", () => {
  applyGlyphs(false);
  expect(borderProps("rounded")).toEqual({ border: true, borderStyle: "rounded", customBorderChars: undefined });
  expect(borderProps("single", ["left"])).toEqual({ border: ["left"], borderStyle: "single", customBorderChars: undefined });
  applyGlyphs(true);
  expect(borderProps("rounded")).toEqual({ border: true, borderStyle: "rounded", customBorderChars: ASCII_GLYPHS.border });
});

describe("wrappedRows", () => {
  test("counts the rows of a word wrap that breaks at spaces", () => {
    expect(wrappedRows("", 10)).toBe(1);
    expect(wrappedRows("one two", 10)).toBe(1);
    // "three" doesn't fit after "one two": it starts a row.
    expect(wrappedRows("one two three", 10)).toBe(2);
    // A word moves whole, so 4 words of 31 cells take 4 rows of 60, not the 3 their
    // length (127 cells) suggests.
    const word = "x".repeat(31);
    expect(wrappedRows([word, word, word, word].join(" "), 60)).toBe(4);
  });

  test("a word longer than a row is cut across rows", () => {
    expect(wrappedRows("x".repeat(25), 10)).toBe(3);
    expect(wrappedRows(`ab ${"x".repeat(25)}`, 10)).toBe(4);
  });

  test("counts wide characters by their cells", () => {
    expect(wrappedRows("日本語 日本語", 8)).toBe(2);
  });

  test("a long word of wide characters: a 2-cell character never splits, so an odd row holds one cell less", () => {
    // 3 cells hold one 2-cell character: 6 rows.
    expect(wrappedRows("日本語日本語", 3)).toBe(6);
    // 41 cells hold 20 of them: 61 take 4 rows.
    expect(wrappedRows("日".repeat(61), 41)).toBe(4);
  });

  test("each line of the text wraps on its own", () => {
    expect(wrappedRows("a\nb\nc", 40)).toBe(3);
    expect(wrappedRows("one two three\nfour", 10)).toBe(3);
  });

  test("spaces count, also at the start and in a run", () => {
    expect(wrappedRows("  abc", 3)).toBe(2);
    expect(wrappedRows("ab    cd", 4)).toBe(2);
  });
});

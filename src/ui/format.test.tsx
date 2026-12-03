import { afterEach, describe, expect, test } from "bun:test";
import { parseColor, TextAttributes, type RGBA } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { applyTheme, theme } from "../theme.ts";
import { builtinThemes, DEFAULT_THEME_ID } from "../themes/index.ts";
import { contrast, MIN_ACCENT_CONTRAST } from "../themes/scheme.ts";
import { applyGlyphs } from "./glyphs.ts";
import { colorRanges, FormattedText, parseIrcText, plainSegments, truncateSegments, underlineRange } from "./format.tsx";

const plain = (text: string) =>
  plainSegments(text)
    .map((s) => s.text)
    .join("");

test("system lines lose mIRC color codes, digits and all", () => {
  // From Ergo's default MOTD: \x03 starts a color, then fg[,bg] digits.
  expect(plain("- this is \x034red\x03 and \x032blue\x03 text.")).toBe(
    "- this is red and blue text.",
  );
  expect(plain("\x031,0 00 \x030,1 01")).toBe(" 00  01");
});

test("bold, italics, underline and reset codes go too", () => {
  expect(plain("\x02bold\x02 \x1Ditalic\x1D \x1Funder\x1F\x0F done")).toBe(
    "bold italic under done",
  );
});

test("the line break of a draft/multiline message shows as a space, so its words stay apart", () => {
  expect(parseIrcText("one\ntwo").map((s) => s.text).join("")).toBe("one two");
});

describe("lineBreaks: the line breaks of a chat line", () => {
  test("a line break stays, as a segment of its own, and leading spaces stay", () => {
    expect(parseIrcText("fn main() {\n    run();\n}", { lineBreaks: true })).toEqual([
      { text: "fn main() {" },
      { text: "\n" },
      { text: "    run();" },
      { text: "\n" },
      { text: "}" },
    ]);
  });

  test("formatting ends at a line break, as each line of the batch starts fresh for a client without draft/multiline", () => {
    expect(parseIrcText("\x02\x034bold red\nplain", { lineBreaks: true })).toEqual([
      { text: "bold red", fg: expect.any(String), bold: true },
      { text: "\n" },
      { text: "plain" },
    ]);
  });

  test("blank lines at the start and the end go, and a run of blank lines shows as one", () => {
    const texts = (t: string) => parseIrcText(t, { lineBreaks: true }).map((s) => s.text);
    expect(texts("\n \nhi\n\n\n\nthere\n\n")).toEqual(["hi", "\n", "\n", "there"]);
    // Only blank lines, formatting codes or not: nothing, not a screen of empty rows.
    expect(texts("\x02" + "\n".repeat(100))).toEqual([]);
  });

  test("a blank line stays a blank line", () => {
    expect(parseIrcText("hello\n\nhow are you", { lineBreaks: true }).map((s) => s.text)).toEqual([
      "hello",
      "\n",
      "\n",
      "how are you",
    ]);
  });
});

describe("strikethrough and monospace", () => {
  test("\\x1E toggles strikethrough, and reset ends it", () => {
    expect(parseIrcText("I \x1Ehate\x1E love \x1Ethis\x0F too")).toEqual([
      { text: "I " },
      { text: "hate", strikethrough: true },
      { text: " love " },
      { text: "this", strikethrough: true },
      { text: " too" },
    ]);
  });

  test("\\x11 toggles monospace, and reset ends it", () => {
    expect(parseIrcText("run \x11bun test\x11 or \x11ls\x0F now")).toEqual([
      { text: "run " },
      { text: "bun test", monospace: true },
      { text: " or " },
      { text: "ls", monospace: true },
      { text: " now" },
    ]);
  });

  test("monospace keeps the sender's color", () => {
    expect(parseIrcText("\x11\x0304red code")).toEqual([{ text: "red code", fg: "#f7768e", monospace: true }]);
  });

  test("system lines lose both codes", () => {
    expect(plain("\x1Eold\x1E \x11new\x11")).toBe("old new");
  });
});

describe("colors without a background", () => {
  const themes = builtinThemes();
  const themeById = (id: string) => themes.find((t) => t.id === id)!.theme;
  afterEach(() => applyTheme(themeById(DEFAULT_THEME_ID)));

  test("every IRC color is readable on the chat and mention backgrounds of every bundled theme", () => {
    const failures: string[] = [];
    for (const { id, theme: t } of themes) {
      applyTheme(t);
      for (let code = 0; code < 99; code++) {
        for (const text of [`\x03${code}hi`, `\x16\x03${code}hi`]) {
          const { fg, bg } = parseIrcText(text)[0]!;
          // In reverse video the color is the background, under text in bgBase.
          const pairs: [string, string][] = bg ? [[fg!, bg]] : [t.bgBase, t.bgMention].map((s) => [fg!, s]);
          for (const [a, b] of pairs) {
            if (contrast(a, b) < MIN_ACCENT_CONTRAST) failures.push(`${id} ${JSON.stringify(text)} ${a} on ${b}`);
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });

  test("white is darkened on a light theme, and a readable color stays as sent", () => {
    applyTheme(themeById("atelier-forest-light"));
    for (const text of ["\x030hello", "\x04abcdefhello"]) {
      const fg = parseIrcText(text)[0]!.fg!;
      expect(contrast(fg, theme.bgBase)).toBeGreaterThanOrEqual(MIN_ACCENT_CONTRAST);
      // Toward the text color, which is dark here, not toward white.
      expect(contrast(fg, "#000000")).toBeLessThan(contrast("#abcdef", "#000000"));
    }
    applyTheme(themeById(DEFAULT_THEME_ID));
    expect(parseIrcText("\x0304red")[0]!.fg).toBe("#f7768e");
  });

  test("a foreground and background pair stays as sent, so a spoiler stays hidden", () => {
    applyTheme(themeById("atelier-forest-light"));
    expect(parseIrcText("\x030,0spoiler")).toEqual([{ text: "spoiler", fg: "#e2e8ff", bg: "#e2e8ff" }]);
    expect(parseIrcText("\x0388,88spoiler")).toEqual([{ text: "spoiler", fg: "#000000", bg: "#000000" }]);
    // A later foreground keeps the background that was sent.
    expect(parseIrcText("\x0301,01a\x0300b")[1]).toEqual({ text: "b", fg: "#e2e8ff", bg: "#565f89" });
  });
});

test("URLs are still links", () => {
  expect(plainSegments("see https://docs.inspircd.org now")).toEqual([
    { text: "see " },
    { text: "https://docs.inspircd.org", href: "https://docs.inspircd.org/" },
    { text: " now" },
  ]);
});

describe("truncateSegments", () => {
  const shown = (segs: { text: string }[]) => segs.map((s) => s.text).join("");

  test("text that fits is kept as it is", () => {
    const segs = parseIrcText("hi https://a.io");
    expect(truncateSegments(segs, 15)).toBe(segs);
  });

  test("a cut link is not a link: what is left could hide the real host", () => {
    const segs = truncateSegments(parseIrcText("docs at https://github.com.evil.example/x"), 27);
    expect(shown(segs)).toBe("docs at https://github.com…");
    expect(segs.some((s) => s.href)).toBe(false);
  });

  test("formatting codes take no room", () => {
    const segs = truncateSegments(parseIrcText("\x034red\x03 and more text"), 8);
    expect(shown(segs)).toBe("red and…");
  });

  test("a colored text that does not fit is cut at the room, and keeps its colors", () => {
    const segs = parseIrcText("\x0304red\x03 \x0309green\x03 \x0312blue\x03 rules: be nice");
    const cut = truncateSegments(segs, 12);
    expect(cut.map((s) => s.text)).toEqual(["red", " ", "green", " ", "b…"]);
    expect(cut.map((s) => s.fg)).toEqual(segs.slice(0, 5).map((s) => s.fg));
  });

  test("a wide colored text is cut between graphemes, and keeps its color", () => {
    // 4 cells, then 10 cells of CJK.
    const segs = parseIrcText("\x0304red \x0312日本語です");
    const cut = truncateSegments(segs, 9);
    expect(shown(cut)).toBe("red 日本…");
    expect(cut[1]!.fg).toBe(segs[1]!.fg);
    // An even room cannot fit a wide character before the ellipsis: one cell short.
    expect(shown(truncateSegments(segs, 10))).toBe("red 日本…");
  });

  test("a segment that fills the room exactly still ends in an ellipsis", () => {
    const segs = truncateSegments(parseIrcText("\x02abcd\x02efgh"), 4);
    expect(shown(segs)).toBe("abc…");
  });

  test("with --ascii, the segment before the cut leaves room for ...", () => {
    applyGlyphs(true);
    try {
      expect(shown(truncateSegments(parseIrcText("\x02abcd\x02efgh"), 6))).toBe("abc...");
      expect(shown(truncateSegments(parseIrcText("\x034red\x03 and more text"), 8))).toBe("red a...");
    } finally {
      applyGlyphs(false);
    }
  });
});

describe("links from other people", () => {
  test("a link always has the link color on the normal background", () => {
    // Text and background in the chat background color: an invisible link.
    for (const text of ["\x041a1b26https://evil.example/", "\x0301,01https://evil.example/", "\x16https://evil.example/"]) {
      const link = parseIrcText(text).find((s) => s.href)!;
      expect(link.bg).toBeUndefined();
      expect(link.fg).toBe(theme.cyan);
    }
  });

  test("a URL that is not safe to open is plain text", () => {
    expect(plainSegments("https://github.com@evil.example/ x")).toEqual([
      { text: "https://github.com@evil.example/" },
      { text: " x" },
    ]);
  });

  test("the href is the encoded URL", () => {
    const link = parseIrcText("https://example.com/?q\\040--incognito").find((s) => s.href)!;
    expect(link.href).toBe("https://example.com/?q%5C040--incognito");
  });
});

test("a link ends at an invisible character, so it opens what it shows", () => {
  expect(plainSegments("get https://example.com/\u202Egpj.exe")).toEqual([
    { text: "get " },
    { text: "https://example.com/", href: "https://example.com/" },
    { text: "\u202Egpj.exe" },
  ]);
});

test("a link with right-to-left letters is still one link", () => {
  const url = "https://he.wikipedia.org/wiki/\u05E2\u05D1";
  expect(plainSegments(url)).toEqual([
    { text: url, href: "https://he.wikipedia.org/wiki/%D7%A2%D7%91" },
  ]);
});

test("underlineRange underlines a range that crosses segments", () => {
  const segs = underlineRange(parseIrcText("hi \x02bob\x02: yo"), { start: 2, end: 6 });
  expect(segs.map(({ text, bold, underline }) => ({ text, bold, underline }))).toEqual([
    { text: "hi", bold: undefined, underline: undefined },
    { text: " ", bold: undefined, underline: true },
    { text: "bob", bold: true, underline: true },
    { text: ": yo", bold: undefined, underline: undefined },
  ]);
  // Nothing changes for a range outside the text, such as one moved before it.
  const plain = parseIrcText("hi");
  expect(underlineRange(plain, { start: -4, end: -1 })).toEqual(plain);
});

describe("strikethrough and monospace on screen", () => {
  let destroy: (() => void) | undefined;
  afterEach(() => {
    destroy?.();
    destroy = undefined;
  });

  /** The spans of `text` drawn by FormattedText in `fg`, as [text, struck through, fg, bg]. */
  async function drawn(text: string, fg = theme.fgPrimary): Promise<[string, boolean, RGBA, RGBA][]> {
    const { renderOnce, captureSpans, renderer } = await testRender(
      <text>
        <FormattedText text={text} defaultFg={fg} />
      </text>,
      { width: 40, height: 1 },
    );
    destroy = () => act(() => renderer.destroy());
    await renderOnce();
    return captureSpans()
      .lines[0]!.spans.filter((s) => s.text.trim())
      .map((s) => [s.text.trim(), (s.attributes & TextAttributes.STRIKETHROUGH) !== 0, s.fg, s.bg]);
  }

  test("struck-through text is drawn struck through, also when it is bold", async () => {
    const spans = await drawn("I \x1ehate\x1e \x02\x1ebold\x0f love this");
    expect(spans.map(([text, struck]) => [text, struck])).toEqual([
      ["I", false],
      ["hate", true],
      ["bold", true],
      ["love this", false],
    ]);
  });

  test("monospace text is drawn on a background, in the line's own color", async () => {
    // A line you sent that the server has not confirmed yet is muted, code and all.
    const spans = await drawn("run \x11bun test\x11 now", theme.fgMuted);
    const span = (shown: string) => spans.find(([text]) => text === shown)!;
    expect(span("bun test")[3]).toEqual(parseColor(theme.bgActiveRow));
    expect(span("bun test")[2]).toEqual(parseColor(theme.fgMuted));
    expect(span("run")[3]).not.toEqual(parseColor(theme.bgActiveRow));
  });
});

test("colorRanges colors plain text, and leaves the sender's colors and links alone", () => {
  const segs = colorRanges(parseIrcText("bob \x0304red\x03 https://x.example bob"), [
    { start: 0, end: 3, fg: "#111111" }, // bob
    { start: 4, end: 7, fg: "#222222" }, // red, colored by the sender
    { start: 8, end: 25, fg: "#333333" }, // the link
    { start: 26, end: 29, fg: "#444444" }, // bob again
  ]);
  const fg = (text: string, nth = 0) => segs.filter((s) => s.text === text)[nth]!.fg;
  expect(fg("bob")).toBe("#111111");
  expect(fg("bob", 1)).toBe("#444444");
  expect(fg("red")).not.toBe("#222222");
  expect(fg("https://x.example")).toBe(theme.cyan);
});

test("colorRanges leaves monospace text and text on the sender's background alone", () => {
  const segs = colorRanges(parseIrcText("\x11bob\x11 \x0399,04bob\x03"), [
    { start: 0, end: 3, fg: "#111111" },
    { start: 4, end: 7, fg: "#111111" },
  ]);
  expect(segs.some((s) => s.fg === "#111111")).toBe(false);
});

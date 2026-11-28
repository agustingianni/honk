import { describe, expect, test } from "bun:test";
import { byteLength, cutText, packJoin, splitAction, splitText, textBudget } from "./splitter.ts";

const me = { nick: "goose", user: "~goose", host: "user/goose" };
const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });

describe("splitText (#162)", () => {
  test("the budget leaves room for our prefix as others see it", () => {
    expect(textBudget(me, "PRIVMSG", "#honk")).toBe(512 - ":goose!~goose@user/goose PRIVMSG #honk :".length - 2);
  });
  test("short text is one part", () => expect(splitText("hi", 100)).toEqual(["hi"]));
  test("cuts after the last space that fits; the parts join back exactly", () => {
    const text = "lorem ipsum dolor ".repeat(67);
    const parts = splitText(text, 100);
    expect(parts.join("")).toBe(text);
    expect(parts.every((p) => byteLength(p) <= 100)).toBe(true);
    expect(parts.slice(0, -1).every((p) => p.endsWith(" "))).toBe(true);
  });
  test("a family emoji: whole graphemes only", () => {
    const family = "\u{1F468}‍\u{1F469}‍\u{1F467}‍\u{1F466}";
    const parts = splitText(family.repeat(40), 100);
    expect(parts.every((p) => [...seg.segment(p)].every((s) => s.segment === family))).toBe(true);
    expect(parts.join("")).toBe(family.repeat(40));
  });
  test("Thai: no part starts with a combining mark", () => {
    const parts = splitText("กินข้าว".repeat(60), 100);
    expect(parts.some((p) => /^[ัิ-ฺ็-๎]/.test(p))).toBe(false);
    expect(parts.join("")).toBe("กินข้าว".repeat(60));
  });
  test("a word longer than the budget after a space", () => {
    const text = "see " + "a".repeat(250) + " ok";
    const parts = splitText(text, 100);
    expect(parts.join("")).toBe(text);
    expect(parts.every((p) => byteLength(p) <= 100)).toBe(true);
  });
  test("zalgo: one grapheme bigger than the budget is cut by code point", () => {
    expect(splitText("e" + "́".repeat(200), 50).every((p) => byteLength(p) <= 50)).toBe(true);
  });
  test("/me: every part is a whole ACTION", () => {
    const parts = splitAction("waves ".repeat(166), 200);
    expect(parts.every((p) => p.startsWith("\x01ACTION ") && p.endsWith("\x01") && byteLength(p) <= 200)).toBe(true);
    expect(parts.map((p) => p.slice(8, -1)).join("")).toBe("waves ".repeat(166));
  });
});

describe("packJoin (#164)", () => {
  const ch = (i: number) => `#j${String(i).padStart(10, "x")}`; // 12 characters
  test("45 channels of 12 characters: lines of at most 510 bytes, nothing cut", () => {
    const lines = packJoin(Array.from({ length: 45 }, (_, i) => ({ name: ch(i) })));
    expect(lines.length).toBe(2);
    expect(lines.every((l) => byteLength(l) <= 510)).toBe(true);
    expect(lines.flatMap((l) => l.slice(5).split(","))).toEqual(Array.from({ length: 45 }, (_, i) => ch(i)));
  });
  test("the channel that doesn't fit starts the next line", () => {
    const lines = packJoin([{ name: "#" + "a".repeat(250) }, { name: "#" + "b".repeat(250) }, { name: "#c" }]);
    expect(lines).toEqual([`JOIN #${"a".repeat(250)},#${"b".repeat(250)}`, "JOIN #c"]);
  });
  test("TARGMAX JOIN", () => {
    expect(packJoin([{ name: "#a" }, { name: "#b" }, { name: "#c" }], { targmax: 2 })).toEqual(["JOIN #a,#b", "JOIN #c"]);
  });
  test("keyed channels first, keys lined up", () => {
    expect(packJoin([{ name: "#open" }, { name: "#k1", key: "one" }, { name: "#k2", key: "two" }])).toEqual([
      "JOIN #k1,#k2,#open one,two",
    ]);
  });
  test("keys count toward the byte limit", () => {
    const lines = packJoin(Array.from({ length: 30 }, (_, i) => ({ name: ch(i), key: "k".repeat(10) })));
    expect(lines.every((l) => byteLength(l) <= 510)).toBe(true);
    for (const l of lines) {
      const [, names = "", keys = ""] = l.split(" ");
      expect(names.split(",").length).toBe(keys.split(",").length);
    }
  });
});

describe("cutText", () => {
  test("text that fits stays whole", () => expect(cutText("hi there", 8)).toBe("hi there"));
  test("cuts at the last whole grapheme that fits", () => {
    // 8 bytes each: a cut inside one would break the letter.
    expect(cutText("👍🏽👍🏽👍🏽", 20)).toBe("👍🏽👍🏽");
    expect(cutText("ab", 0)).toBe("");
  });
});

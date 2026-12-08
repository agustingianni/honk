import { describe, expect, test } from "bun:test";
import { EMOJI, matchWordStarts, searchEmoji } from "./emoji.ts";
import { POPULAR_EMOJI } from "./emojiPopular.ts";

describe("matchWordStarts", () => {
  test("matches pieces of the query at the start of the parts, in order", () => {
    expect(matchWordStarts("hee", "heart_eyes")).toEqual([0, 1, 6]);
    expect(matchWordStarts("fe", "fire_engine")).toEqual([0, 5]);
  });

  test("skips parts", () => {
    expect(matchWordStarts("smheart", "smiling_face_with_three_hearts")).toEqual([0, 1, 24, 25, 26, 27, 28]);
  });

  test("does not match letters inside a word", () => {
    expect(matchWordStarts("thu", "toothbrush")).toBeNull();
    expect(matchWordStarts("thu", "lithuania")).toBeNull();
    expect(matchWordStarts("thu", "thought_balloon")).toBeNull();
  });

  test("does not match parts out of order", () => {
    expect(matchWordStarts("eh", "heart_eyes")).toBeNull();
  });

  test("tries a shorter piece when the longest one leaves no match", () => {
    // "ca" could all go to "cat", but then nothing is left for the "a" of "angry".
    expect(matchWordStarts("caa", "cat_angry")).toEqual([0, 1, 4]);
  });

  test("takes an underscore in the query as the end of a piece", () => {
    expect(matchWordStarts("heart_e", "heart_eyes")).toEqual([0, 1, 2, 3, 4, 6]);
    expect(matchWordStarts("hea_ey", "heart_eyes")).toEqual([0, 1, 2, 6, 7]);
  });
});

describe("searchEmoji", () => {
  test("puts names that start with the query first, then the rest", () => {
    const names = searchEmoji("heart").map((m) => m.name);
    expect(names[0]).toBe("heart");
    const firstWordStart = names.findIndex((n) => !n.startsWith("heart"));
    expect(names.slice(firstWordStart)).toContain("sparkling_heart");
    expect(names.slice(0, firstWordStart).every((n) => n.startsWith("heart"))).toBe(true);
  });

  test("puts the most used emoji first, then the table order", () => {
    expect(searchEmoji("fir").slice(0, 2).map((m) => m.name)).toEqual(["fire", "firefighter"]);
    expect(searchEmoji("hea")[0]!.name).toBe("heart");
    // A popular emoji beats a rare exact name.
    expect(searchEmoji("ok")[0]!.name).toBe("ok_hand");
    // "+1" is popular, and thumbsup is the same emoji.
    expect(searchEmoji("th")[0]!.name).toBe("thumbsup");
    // Not in the popular list: the table order, faces before flags.
    expect(searchEmoji("sw").slice(0, 2).map((m) => m.name)).toEqual(["sweat_smile", "sweat"]);
  });

  test("finds nothing for separators alone", () => {
    expect(searchEmoji("_")).toEqual([]);
    expect(searchEmoji("__")).toEqual([]);
    expect(searchEmoji("-")).toEqual([]);
  });

  test("splits words at a hyphen too", () => {
    expect(matchWordStarts("rex", "t-rex")).toEqual([2, 3, 4]);
    expect(searchEmoji("potable").map((m) => m.name)).toContain("non-potable_water");
  });

  test("shows an emoji with several names once, by its best name", () => {
    // "shoe" and "mans_shoe" are both 👞, and both match "s".
    expect(EMOJI.get("shoe")).toBe(EMOJI.get("mans_shoe")!);
    for (const query of ["s", "f", "b", "la"]) {
      const emoji = searchEmoji(query).map((m) => EMOJI.get(m.name));
      expect(emoji.length).toBe(new Set(emoji).size);
    }
  });

  test("finds signs such as +1", () => {
    expect(searchEmoji("+1")[0]!.name).toBe("+1");
  });
});

test("every popular shortcode is in the table, once", () => {
  expect(POPULAR_EMOJI.filter((name) => !EMOJI.has(name))).toEqual([]);
  expect(new Set(POPULAR_EMOJI.map((name) => EMOJI.get(name))).size).toBe(POPULAR_EMOJI.length);
});

test("the table maps every shortcode to an emoji", () => {
  expect(EMOJI.size).toBeGreaterThan(1800);
  expect(EMOJI.get("thumbsup")).toBe("👍");
});

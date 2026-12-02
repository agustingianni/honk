import { describe, expect, test } from "bun:test";
import { saslprep } from "./saslprep.ts";

describe("saslprep", () => {
  // RFC 4013, section 3, and the RFC 3454 tables it uses.
  test.each([
    ["I\u00ADX", "IX"], // soft hyphen: mapped to nothing
    ["user", "user"],
    ["USER", "USER"], // no case folding
    ["\u00AA", "a"], // NFKC
    ["\u2168", "IX"], // NFKC
    ["a\u00A0b", "a b"], // a non-ASCII space becomes a space
    ["p\u00E4ss\u200Bw", "p\u00E4ss w"],
    ["\u05D0\u05D1", "\u05D0\u05D1"], // right to left only is fine
  ])("%j -> %j", (input, out) => expect(saslprep(input)).toBe(out));

  test.each([
    ["\u0007", "a control character"],
    ["a\uE000", "a private use character"],
    ["a\uFFFE", "a noncharacter"],
    ["a\u200Eb", "a direction mark"],
    ["\u0627\u0031", "right to left that ends with a number"],
    ["\u05D0a\u05D1", "right to left mixed with left to right"],
  ])("%j is refused: %s", (input) => expect(saslprep(input)).toBeUndefined());
});

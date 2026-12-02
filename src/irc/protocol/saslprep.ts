/**
 * SASLprep (RFC 4013), the stringprep profile SCRAM uses for names and passwords, as a
 * query: unassigned code points pass. It returns undefined for a string it refuses.
 *
 *   saslprep("I\u00ADX") -> "IX"      (soft hyphen mapped to nothing)
 *   saslprep("\u2168")   -> "IX"      (NFKC)
 *   saslprep("\u0007")   -> undefined (a control character)
 *
 * The bidirectional rule tells right-to-left letters by their script (Hebrew, Arabic,
 * Syriac, Thaana, NKo), as JavaScript has no Bidi_Class: close to RFC 3454 table D.1.
 */

/** RFC 3454 C.1.2, non-ASCII spaces: mapped to a space. */
const NON_ASCII_SPACE = /[\u00A0\u1680\u2000-\u200B\u202F\u205F\u3000]/gu;
/** RFC 3454 B.1, "commonly mapped to nothing". */
const MAPPED_TO_NOTHING = /[\u00AD\u034F\u1806\u180B-\u180D\u200B-\u200D\u2060\uFE00-\uFE0F\uFEFF]/gu;
/** RFC 3454 C.2.1 through C.9, the characters SASLprep refuses after mapping (C.1.2 is mapped away). */
const PROHIBITED = new RegExp(
  [
    "[\\u0000-\\u001F\\u007F]", // C.2.1 ASCII controls
    "[\\u0080-\\u009F\\u06DD\\u070F\\u180E\\u200C\\u200D\\u2028\\u2029\\u2060-\\u2063\\u206A-\\u206F\\uFEFF\\uFFF9-\\uFFFC\\u{1D173}-\\u{1D17A}]", // C.2.2
    "[\\uE000-\\uF8FF\\u{F0000}-\\u{FFFFD}\\u{100000}-\\u{10FFFD}]", // C.3 private use
    "[\\uFDD0-\\uFDEF\\uFFFE\\uFFFF\\u{1FFFE}\\u{1FFFF}\\u{2FFFE}\\u{2FFFF}\\u{3FFFE}\\u{3FFFF}\\u{4FFFE}\\u{4FFFF}\\u{5FFFE}\\u{5FFFF}\\u{6FFFE}\\u{6FFFF}\\u{7FFFE}\\u{7FFFF}\\u{8FFFE}\\u{8FFFF}\\u{9FFFE}\\u{9FFFF}\\u{AFFFE}\\u{AFFFF}\\u{BFFFE}\\u{BFFFF}\\u{CFFFE}\\u{CFFFF}\\u{DFFFE}\\u{DFFFF}\\u{EFFFE}\\u{EFFFF}\\u{FFFFE}\\u{FFFFF}\\u{10FFFE}\\u{10FFFF}]", // C.4 noncharacters
    "[\\uD800-\\uDFFF]", // C.5 surrogates (only lone ones reach a string)
    "[\\uFFF9-\\uFFFD]", // C.6
    "[\\u2FF0-\\u2FFB]", // C.7
    "[\\u0340\\u0341\\u200E\\u200F\\u202A-\\u202E\\u206A-\\u206F]", // C.8
    "[\\u{E0001}\\u{E0020}-\\u{E007F}]", // C.9 tags
  ].join("|"),
  "u",
);
/** A right-to-left letter: RFC 3454 D.1, by script. */
const RAND_AL = /(?=\p{L})[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;

export function saslprep(input: string): string | undefined {
  const s = input.replace(NON_ASCII_SPACE, " ").replace(MAPPED_TO_NOTHING, "").normalize("NFKC");
  if (PROHIBITED.test(s)) return undefined;
  const chars = [...s];
  if (chars.some((c) => RAND_AL.test(c))) {
    // RFC 3454 section 6: no left-to-right letter, and right-to-left at both ends.
    if (chars.some((c) => /\p{L}/u.test(c) && !RAND_AL.test(c))) return undefined;
    if (!RAND_AL.test(chars[0]!) || !RAND_AL.test(chars.at(-1)!)) return undefined;
  }
  return s;
}

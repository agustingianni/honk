/**
 * C1 controls and Unicode bidi controls. OpenTUI draws them as nothing, but
 * other programs show text with bidi, so U+202E (RIGHT-TO-LEFT OVERRIDE) in a
 * nick or a message could turn the text after it around: "photo" U+202E
 * "gpj.exe" shows as "photoexe.jpg". Text leaves honk without them:
 * notifications and copied text.
 */
const BIDI_AND_C1_RANGES = "\\x80-\\x9f\\u061c\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069";
const BIDI_AND_C1 = new RegExp(`[${BIDI_AND_C1_RANGES}]`, "g");

/** BIDI_AND_C1 plus C0 controls and DEL. Not global, so `test` keeps no state between calls. */
const CONTROLS = new RegExp(`[\\x00-\\x1f\\x7f${BIDI_AND_C1_RANGES}]`);

/** `text` without C1 controls and bidi controls. */
export function withoutBidiControls(text: string): string {
  return text.replace(BIDI_AND_C1, "");
}

/** True if `text` has a C0 control, DEL, a C1 control or a bidi control. */
export function hasControlChars(text: string): boolean {
  return CONTROLS.test(text);
}

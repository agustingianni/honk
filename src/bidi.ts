/**
 * C1 controls and Unicode bidi controls. OpenTUI draws them as nothing, but
 * other programs show text with bidi, so U+202E (RIGHT-TO-LEFT OVERRIDE) in a
 * nick or a message could turn the text after it around: "photo" U+202E
 * "gpj.exe" shows as "photoexe.jpg". Text leaves honk without them:
 * notifications and copied text.
 */
const BIDI_AND_C1 = /[\x80-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** `text` without C1 controls and bidi controls. */
export function withoutBidiControls(text: string): string {
  return text.replace(BIDI_AND_C1, "");
}

/**
 * C0 controls but tab and newline, and DEL. OpenTUI draws them as nothing, but text
 * honk writes outside OpenTUI would keep them: ESC starts a terminal sequence (an OSC 52
 * clipboard write, a reset), and an ESC in a paste can end a shell's bracketed paste.
 */
const C0_AND_DEL = /[\x00-\x08\x0b-\x1f\x7f]/g;

/**
 * `text` as it may leave honk, for the terminal outside OpenTUI, a notification or the
 * clipboard: without control characters (but tabs and newlines) and bidi controls.
 *
 *   withoutControls("Invalid port: \x1b]52;c;aGk=\x07") -> "Invalid port: ]52;c;aGk="
 */
export function withoutControls(text: string): string {
  return withoutBidiControls(text.replace(C0_AND_DEL, ""));
}

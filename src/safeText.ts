/**
 * Text as it may leave honk: printed to the terminal outside OpenTUI, sent as a
 * notification, or copied. Nicks, channel names, messages and links come from other
 * people, and OpenTUI only cleans what it draws itself (dev/terminalFuzz.ts checks it).
 *
 * - C0 controls but tab and newline, and DEL: ESC starts a terminal sequence, such as
 *   an OSC 52 clipboard write or a reset, and an ESC in a paste can end a shell's
 *   bracketed paste early.
 * - C1 controls: U+009B and U+009D are CSI and OSC to some terminals.
 * - Bidi controls: other programs show text with bidi, so U+202E (RIGHT-TO-LEFT
 *   OVERRIDE) in a nick could turn the text after it around: "photo" U+202E "gpj.exe"
 *   shows as "photoexe.jpg".
 */
const CONTROLS = /(?![\t\n])[\p{Cc}\p{Bidi_Control}]/gu;

/**
 * `text` without control characters (but tabs and newlines) and bidi controls:
 *
 *   withoutControls("Invalid port: \x1b]52;c;aGk=\x07") -> "Invalid port: ]52;c;aGk="
 */
export function withoutControls(text: string): string {
  return text.replace(CONTROLS, "");
}

/**
 * `text` on one row: each line break becomes a space. For a server's text inside one of
 * honk's own messages, where a "\n" starts a new line: a reason with a "\n" in it could
 * show a line that looks like honk's own advice, such as a /trust command.
 *
 *   oneLine("K-lined\r\nfor spam") -> "K-lined for spam"
 */
export function oneLine(text: string): string {
  return text.replace(/\r\n|[\r\n]/g, " ");
}

/**
 * Prints a line to stdout before or after the TUI. honk prints only through say and
 * sayError: a line may hold a link a web page wrote, or a name from the network.
 */
export function say(line: string): void {
  console.log(withoutControls(line));
}

/** Like say, to stderr. */
export function sayError(line: string): void {
  console.error(withoutControls(line));
}

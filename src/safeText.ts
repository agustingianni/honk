import { writeSync } from "node:fs";

/** The longest body of an escape sequence: a sequence with no end within it keeps its body. */
const MAX_SEQUENCE = 512;

/** CSI: ESC [ or U+009B, parameter bytes, intermediate bytes, one final byte. */
const CSI = String.raw`(?:\x1b\[|\x9b)[\x30-\x3f]{0,${MAX_SEQUENCE}}[\x20-\x2f]{0,${MAX_SEQUENCE}}[\x40-\x7e]`;
/** OSC: ESC ] or U+009D, up to BEL, ESC \ or U+009C. */
const OSC = String.raw`(?:\x1b\]|\x9d)[^]{0,${MAX_SEQUENCE}}?(?:\x07|\x1b\\|\x9c)`;
/** DCS, SOS, PM and APC: ESC P, X, ^ or _, or U+0090, U+0098, U+009E or U+009F, up to ESC \ or U+009C. */
const STRING = String.raw`(?:\x1b[PX^_]|[\x90\x98\x9e\x9f])[^]{0,${MAX_SEQUENCE}}?(?:\x1b\\|\x9c)`;
/**
 * Any other ESC, then intermediate bytes and one final byte, such as ESC c (a reset) or
 * ESC ( B (a character set). Not ESC [, ], P, X, ^ or _: those open the sequences above.
 */
const ESCAPE = String.raw`\x1b(?![\[\]PX^_])[\x20-\x2f]{0,${MAX_SEQUENCE}}[\x30-\x7e]`;
const SEQUENCES = new RegExp([CSI, OSC, STRING, ESCAPE].join("|"), "g");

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
 * `text` without terminal escape sequences, then without the control characters left
 * (but tabs and newlines) and bidi controls:
 *
 *   withoutControls("Invalid port: \x1b]52;c;aGk=\x07") -> "Invalid port: "
 *   withoutControls("\x1b]52;c;aGk= never ended") -> "]52;c;aGk= never ended"
 */
export function withoutControls(text: string): string {
  return withoutEscapes(text).replace(CONTROLS, "");
}

/**
 * `text` without whole terminal escape sequences (see withoutControls), but with every
 * other control character. For text that still has IRC formatting codes to remove:
 *
 *   withoutEscapes("\x1b[1mhi\x1b[0m \x0304red") -> "hi \x0304red"
 */
export function withoutEscapes(text: string): string {
  return text.replace(SEQUENCES, "");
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

let titlePushed = false;

/**
 * Saves the terminal's title ("push") once the TUI has started, or gives it back
 * ("pop") after the TUI has closed, with the xterm title stack. A pop without a push
 * before it does nothing, so a second pop is safe. It writes a fixed sequence and takes
 * no text, so nothing from the network goes through it. The write is synchronous: honk
 * exits right after the pop. See src/terminalTitle.ts.
 */
export function titleStack(op: "push" | "pop"): void {
  if (op === "pop" && !titlePushed) return;
  titlePushed = op === "push";
  writeSync(1, op === "push" ? "\x1b[22;0t" : "\x1b[23;0t");
}

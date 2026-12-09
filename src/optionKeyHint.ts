// What to say when a Mac terminal types a character for an Option key instead of
// sending Alt.

import { actionFor, does, formatKey, isMac, keyName, leaderKeyName, parseKey } from "./keys.ts";
import { docsUrl } from "./docsUrl.ts";

/**
 * What a Mac terminal types for Option keys, when the terminal does not send Option
 * as Alt. These are the characters of the U.S. and ABC layouts, for the keys honk
 * binds by default; a test checks that each default Alt key is here. Left out:
 * Option+U, a dead key that types nothing until the next key, and Option+3 and
 * Option+6, whose "£" and "§" other layouts type without Option (Shift+3 on a UK
 * Mac, a key of its own on ISO keyboards).
 *
 * | Key      | Types |
 * |----------|-------|
 * | Option+H | ˙     |
 * | Option+L | ¬     |
 * | Option+W | ∑     |
 * | Option+1 | ¡     |
 * | Option+2 | ™     |
 * | ...      |       |
 * | Option+9 | ª     |
 */
export const OPTION_CHARS: Readonly<Record<string, string>> = {
  "˙": "h",
  "¬": "l",
  "∑": "w",
  "µ": "m",
  "¡": "1",
  "™": "2",
  "¢": "4",
  "∞": "5",
  "¶": "7",
  "•": "8",
  "ª": "9",
};

/**
 * The line to show when `typed` is what a Mac terminal types for the Option key of
 * one of honk's actions, or undefined. Only on macOS: elsewhere these are just
 * characters.
 *
 *   optionKeyHint("¬") -> '"¬" is what Option+L types ... Or press Ctrl+X L, which works in every terminal.'
 */
export function optionKeyHint(typed: string): string | undefined {
  const letter = isMac() ? OPTION_CHARS[typed] : undefined;
  if (!letter) return undefined;
  const option = parseKey(`alt+${letter}`)!;
  const action = actionFor(option);
  if (!action) return undefined;
  const key = formatKey(option);
  const leader = leaderKeyName(action);
  const omnibox = keyName("omnibox");
  // The user may have typed it on purpose, so this says what the key does, not that
  // something is wrong.
  const instead = leader
    ? `Or press ${leader}, which works in every terminal.`
    : `Or use the omnibox${omnibox ? ` (${omnibox})` : ""}.`;
  return (
    `"${typed}" is what ${key} types when the terminal does not send Option as Alt. ` +
    `To ${does(action)} with ${key}, see ${docsUrl("using/keys/#option-on-macos")}. ${instead}`
  );
}

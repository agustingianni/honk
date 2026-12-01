// How honk names the Alt key, and what to say when a Mac terminal types a
// character for an Option key instead of sending Alt.
//
// Mac keyboards label the key Option, so hints and help say "Option+L" on macOS
// and "Alt+L" elsewhere. honk sees the OS it runs on, not the keyboard's: over
// SSH from a Mac to Linux, it says "Alt+L".

/** Whether honk runs on macOS. index.tsx sets it with applyPlatform; tests keep false. */
const platform = { mac: false };

export function applyPlatform(name: NodeJS.Platform): void {
  platform.mac = name === "darwin";
}

/** "Alt+L", or "Option+L" on macOS. */
export function altKey(key: string): string {
  return `${platform.mac ? "Option" : "Alt"}+${key}`;
}

/** Puts the name in use in text written with "Alt+", such as a command's summary. */
export function withAltName(text: string): string {
  return platform.mac ? text.replaceAll("Alt+", "Option+") : text;
}

/**
 * What a Mac terminal types for the Option keys honk uses, when the terminal does
 * not send Option as Alt. These are the characters of the U.S. and ABC layouts;
 * other layouts type other ones and get no hint. Option+U is not here: it is a
 * dead key, which types nothing until the next key.
 *
 * | Key      | Types | Does in honk          |
 * |----------|-------|-----------------------|
 * | Option+L | ¬     | open the channel list |
 * | Option+W | ∑     | close this buffer     |
 * | Option+1 | ¡     | go to pin 1           |
 * | Option+2 | ™     | go to pin 2           |
 * | ...      |       |                       |
 * | Option+9 | ª     | go to pin 9           |
 */
const OPTION_CHARS: Readonly<Record<string, { key: string; does: string }>> = {
  "¬": { key: "L", does: "open the channel list" },
  "∑": { key: "W", does: "close this buffer" },
  ...Object.fromEntries(
    ["¡", "™", "£", "¢", "∞", "§", "¶", "•", "ª"].map((char, i) => [char, { key: `${i + 1}`, does: `go to pin ${i + 1}` }]),
  ),
};

/**
 * The line to show when `typed` is what a Mac terminal types for one of honk's
 * Option keys, or undefined. Only on macOS: elsewhere these are just characters.
 */
export function optionKeyHint(typed: string): string | undefined {
  const option = platform.mac ? OPTION_CHARS[typed] : undefined;
  if (!option) return undefined;
  return (
    `Option+${option.key} typed "${typed}", so honk did not ${option.does}. ` +
    'Set your terminal to send Option as Alt (README: "Option on macOS"), or use the omnibox (Ctrl+K).'
  );
}

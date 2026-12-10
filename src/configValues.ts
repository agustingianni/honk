// The checks of single config values that both config.ts and the table of settings in
// settings.ts use, and the ConfigError they throw. This module imports neither of those
// files, so the two never load each other:
//
//   readHighlights("config.json", ["honk", " "])
//     -> throws: config.json: "highlights" must be a list of words, such as ["honk", "deploy failed"], with no empty word

import { parseProxyUrl } from "./irc/protocol/socks5.ts";

/** A JSON object: not null, not an array. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A config file honk can't use. The message names the file and says what is wrong. */
export class ConfigError extends Error {}

/**
 * True when `err` comes from a config file honk can't use, such as a ConfigError or a
 * missing file (ENOENT), and not from a bug in honk, which goes on to reportBug.
 */
export function isFileProblem(err: unknown): boolean {
  return err instanceof ConfigError || Boolean((err as NodeJS.ErrnoException | undefined)?.code);
}

/**
 * The line /reload says for a config file honk can't use. A ConfigError names the file.
 * Some end in a period, some don't:
 *
 *   nothingChanged(new ConfigError("/x/config.json is not a JSON object"))
 *     -> "/x/config.json is not a JSON object. Nothing changed."
 */
export function nothingChanged(err: unknown): string {
  return `${(err as Error).message.replace(/\.?$/, ".")} Nothing changed.`;
}

export function isNameList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

/**
 * Throws a ConfigError unless `value` is a command as a list of words with a first
 * word, such as ["pass", "show", "libera"]: "passwordCommand" and "linkCommand".
 * `orFalse` is the end of the message for a key that also takes false.
 */
export function checkCommand(path: string, key: string, example: string, value: unknown, orFalse = ""): void {
  if (!(isNameList(value) && value[0])) {
    throw new ConfigError(`${path}: "${key}" must be a command as a list of words, such as ${example}${orFalse}, not ${JSON.stringify(value)}`);
  }
}

/**
 * A "highlights" list, top level or of a server: words such as ["honk", "deploy failed"].
 * A blank word would match every space, so it is an error.
 */
export function readHighlights(path: string, value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isNameList(value) || value.some((v) => v.trim() === "")) {
    throw new ConfigError(`${path}: "highlights" must be a list of words, such as ["honk", "deploy failed"], with no empty word`);
  }
  // " honk" would need a space before it, even at the start of a line.
  return value.map((v) => v.trim());
}

/**
 * A "proxy" URL, at the top level or in a server (#377), checked: "socks5h://127.0.0.1:9050".
 * Kept as written; the manager reads it with parseProxyUrl.
 */
export function readProxy(path: string, value: unknown, host?: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  const key = host === undefined ? '"proxy"' : `"proxy" of ${host}`;
  const example = 'such as "socks5h://127.0.0.1:9050"';
  if (typeof value !== "string") throw new ConfigError(`${path}: ${key} must be a URL, ${example}, not ${JSON.stringify(value)}`);
  const proxy = parseProxyUrl(value);
  if (typeof proxy === "string") throw new ConfigError(`${path}: ${key} ${proxy}, ${example}, not ${JSON.stringify(value)}`);
  return value;
}

/**
 * `value` when it is one of `values`, or undefined when the file leaves it out or writes
 * null. Any other value is a ConfigError that names `key` and the value. With
 * `nullIsLeftOut` false, null is an error too:
 *
 *   oneOf("honk.json", "images.preview", IMAGE_PREVIEW_MODES, "auto")
 *   // honk.json: "images.preview" must be one of "click", "off", not "auto"
 */
export function oneOf<T extends string>(
  path: string,
  key: string,
  values: readonly T[],
  value: unknown,
  nullIsLeftOut = true,
): T | undefined {
  if (value === undefined || (value === null && nullIsLeftOut)) return undefined;
  if (!values.includes(value as T)) {
    throw new ConfigError(
      `${path}: "${key}" must be one of ${values.map((v) => `"${v}"`).join(", ")}, not ${JSON.stringify(value)}`,
    );
  }
  return value as T;
}

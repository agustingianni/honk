// Reads and writes one setting in the config file, for the settings screen and the
// theme picker. honk edits the file's text, not a parsed copy, so your spacing, key
// order and other keys stay as they were:
//
//   setSettingInText('{\n  "bell": false,\n  "servers": []\n}', "bell", true)
//     -> '{\n  "bell": true,\n  "servers": []\n}'

import { existsSync, readFileSync } from "node:fs";
import { findNodeAtLocation, type Node, parseTree, type ParseError } from "jsonc-parser";
import { configFileTarget } from "./config.ts";
import { ConfigError } from "./configValues.ts";
import { readSettings, SETTINGS, type SettingKey, type SettingValues } from "./settings.ts";
import { writeFileAtomic } from "./writeFileAtomic.ts";

/**
 * A value as the file shows it: JSON, with a space after each comma of a short list,
 * as people write it by hand.
 *
 *   jsonText(["honk", "deploy failed"]) -> '["honk", "deploy failed"]'
 */
function jsonText(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(jsonText).join(", ")}]`;
  return JSON.stringify(value);
}

/** The top-level object of `text`, or a ConfigError when the text is not a JSON object. */
function topObject(path: string, text: string): Node {
  const errors: ParseError[] = [];
  const root = parseTree(text, errors, { allowTrailingComma: false, disallowComments: true });
  if (!root || root.type !== "object" || errors.length > 0) throw new ConfigError(`${path} is not a JSON object, so honk did not change it`);
  return root;
}

/**
 * `text` with the top-level `key` set to `value`, or taken out when `value` is
 * undefined. A new key goes first, indented like the key after it. Throws a
 * ConfigError when the text is not a JSON object, so a broken file is never written.
 */
export function setSettingInText(text: string, key: string, value: unknown, path = "the config file"): string {
  const root = topObject(path, text);
  const props = root.children ?? [];
  // JSON.parse keeps the last of two same keys, and an edit of one would change nothing.
  if (props.filter((p) => p.children?.[0]?.value === key).length > 1) {
    throw new ConfigError(`${path}: "${key}" is in the file twice, so honk did not change it. Remove one`);
  }
  const at = props.findIndex((p) => p.children?.[0]?.value === key);
  const prop = props[at];

  if (prop && value !== undefined) {
    const old = findNodeAtLocation(root, [key])!;
    return text.slice(0, old.offset) + jsonText(value) + text.slice(old.offset + old.length);
  }
  if (prop) {
    // Out with what follows it up to the next key, or, for the last key, with the comma
    // and the space before it.
    const next = props[at + 1];
    const prev = props[at - 1];
    const [from, to] = next
      ? [prop.offset, next.offset]
      : prev
        ? [prev.offset + prev.length, prop.offset + prop.length]
        : [root.offset + 1, root.offset + root.length - 1];
    const cut = text.slice(0, from) + text.slice(to);
    // The last key gone: "{}" is left, not "{\n}".
    return next || prev ? cut : text.slice(0, root.offset) + "{}" + text.slice(root.offset + root.length);
  }
  if (value === undefined) return text;
  const entry = `${JSON.stringify(key)}: ${jsonText(value)}`;
  const first = props[0];
  if (!first) return `${text.slice(0, root.offset)}{ ${entry} }${text.slice(root.offset + root.length)}`;
  const lineStart = text.lastIndexOf("\n", first.offset) + 1;
  const before = text.slice(lineStart, first.offset);
  // Keys on their own lines: one more line, with their indent. Else on the same line.
  const sep = /^\s*$/.test(before) && lineStart > root.offset ? `,\n${before}` : ", ";
  return text.slice(0, first.offset) + entry + sep + text.slice(first.offset);
}

/**
 * The settings the config file at `configPath` holds, checked as readConfig checks them.
 * A key left out is undefined. A missing file holds none. Throws a ConfigError for a
 * file honk can't use.
 */
export function readSettingsFile(configPath: string): SettingValues {
  const path = configFileTarget(configPath);
  if (!existsSync(path)) return readSettings(configPath, {});
  const text = readFileSync(path, "utf-8");
  topObject(configPath, text);
  return readSettings(configPath, JSON.parse(text) as Record<string, unknown>);
}

/**
 * Writes `value` for `key` in the config file, or takes the key out when `value` is
 * undefined, so honk uses the default. Creates the file, and its folder, when it is
 * missing. Checks the new text first: a value the setting refuses throws a ConfigError
 * and the file stays as it was.
 *
 *   saveSettingInFile("~/.config/honk/config.json", "joinPart", "smart")
 */
export function saveSettingInFile<K extends SettingKey>(configPath: string, key: K, value: SettingValues[K] | undefined): void {
  const path = configFileTarget(configPath);
  const exists = existsSync(path);
  if (!exists && value === undefined) return;
  const text = exists ? readFileSync(path, "utf-8") : "{}\n";
  const next = exists ? setSettingInText(text, key, value, configPath) : `${JSON.stringify({ [key]: value }, null, 2)}\n`;
  const parsed = JSON.parse(next) as Record<string, unknown>;
  if (value !== undefined) SETTINGS[key].read(configPath, key, parsed[key]);
  readSettings(configPath, parsed);
  if (next !== text || !exists) writeFileAtomic(path, next);
}

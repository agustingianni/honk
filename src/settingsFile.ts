// Reads and writes one setting in the config file, for the settings screen and the
// theme picker. honk edits the file's text, not a parsed copy, so your spacing, key
// order and other keys stay as they were:
//
//   setSettingInText('{\n  "bell": false,\n  "servers": []\n}', "bell", true)
//     -> '{\n  "bell": true,\n  "servers": []\n}'

import { existsSync, readFileSync } from "node:fs";
import { configFileTarget } from "./config.ts";
import { jsonSpans, memberText, valueText } from "./configServers.ts";
import { ConfigError } from "./configValues.ts";
import { readSettings, SETTINGS, type SettingKey, type SettingValues } from "./settings.ts";
import { writeFileAtomic } from "./writeFileAtomic.ts";

/** `text` parsed, or a ConfigError when it is not a JSON object. */
function parseObject(path: string, text: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ConfigError(`${path} is not a JSON object, so honk did not change it`);
  }
  return parsed as Record<string, unknown>;
}

/**
 * `text` with the top-level `key` set to `value`, or taken out when `value` is
 * undefined. A new key goes first, indented like the key after it. Throws a
 * ConfigError when the text is not a JSON object, so a broken file is never written.
 */
export function setSettingInText(text: string, key: string, value: unknown, path = "the config file"): string {
  parseObject(path, text);
  const root = jsonSpans(text);
  const props = root.members ?? [];
  const at = props.findIndex((p) => p.key === key);
  // JSON.parse keeps the last of two same keys, and an edit of one would change nothing.
  if (props.filter((p) => p.key === key).length > 1) {
    throw new ConfigError(`${path}: "${key}" is in the file twice, so honk did not change it. Remove one`);
  }
  const prop = props[at];

  if (prop && value !== undefined) return text.slice(0, prop.value.start) + valueText(value) + text.slice(prop.value.end);
  if (prop) {
    // Out with what follows it up to the next key, or, for the last key, with the comma
    // and the space before it.
    const next = props[at + 1];
    const prev = props[at - 1];
    if (!next && !prev) return `${text.slice(0, root.start)}{}${text.slice(root.end)}`;
    const [from, to] = next ? [prop.keyStart, next.keyStart] : [prev!.value.end, prop.value.end];
    return text.slice(0, from) + text.slice(to);
  }
  if (value === undefined) return text;
  const entry = memberText(key, value);
  const first = props[0];
  if (!first) return `${text.slice(0, root.start)}{ ${entry} }${text.slice(root.end)}`;
  const lineStart = text.lastIndexOf("\n", first.keyStart) + 1;
  const before = text.slice(lineStart, first.keyStart);
  // Keys on their own lines: one more line, with their indent and line ending. Else on
  // the same line.
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const sep = /^\s*$/.test(before) && lineStart > root.start ? `,${eol}${before}` : ", ";
  return text.slice(0, first.keyStart) + entry + sep + text.slice(first.keyStart);
}

/**
 * The settings the config file at `configPath` holds, checked as readConfig checks them.
 * A key left out is undefined. A missing file holds none. Throws a ConfigError for a
 * file honk can't use.
 */
export function readSettingsFile(configPath: string): SettingValues {
  const path = configFileTarget(configPath);
  if (!existsSync(path)) return readSettings(configPath, {});
  return readSettings(configPath, parseObject(configPath, readFileSync(path, "utf-8")));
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

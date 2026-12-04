// What the settings screen shows for each setting, and how a key changes it. Pure
// functions, so the screen (SettingsView.tsx) only draws and reads keys:
//
//   settingTitle("joinPart")          -> "Join part"      the row's name
//   shownValue("joinPart", undefined) -> "all"            the default, dimmed
//   stepValue("joinPart", "all", 1)   -> "smart"          Right on the row
//   parseTyped("highlights", "honk, deploy failed") -> { value: ["honk", "deploy failed"] }

import { SETTING_SCOPE, SETTINGS, type Setting, type SettingKey, type SettingValues } from "../settings.ts";
import { rankMatches, shorterFirst } from "./fuzzy.ts";

/** The screen's sections, in order. Each setting is in one; settingsRows.test.ts checks it. */
export const SETTING_GROUPS: readonly { name: string; keys: readonly SettingKey[] }[] = [
  { name: "Look", keys: ["theme", "density", "timestamps", "nickColumnMax", "colorNamesInText", "ascii", "lagThreshold"] },
  { name: "Chat", keys: ["joinPart", "highlights", "pasteConfirmLines", "countBotUnread", "sendTyping", "mouse", "linkCommand"] },
  { name: "Alerts", keys: ["notifications", "bell", "title", "programStatus"] },
  { name: "Network", keys: ["ctcpReplies", "ctcpTime", "proxy"] },
];

/** What the screen needs besides the table: the themes there are, by id, with their names. */
export interface SettingsContext {
  themes: readonly { id: string; name: string }[];
}

/** What each value of a setting with a few fixed values does, shown in its list of choices. */
const CHOICE_HELP: Partial<Record<SettingKey, ReadonlyMap<unknown, string>>> = {
  joinPart: new Map([
    ["all", "every join, part and quit line"],
    ["smart", "only of people who talked in the last 10 minutes"],
    ["none", "no join, part or quit lines"],
  ]),
  density: new Map([
    ["auto", "compact below 30 rows, else comfortable"],
    ["comfortable", "a row of padding around the headers and bars"],
    ["compact", "no padding, so more chat lines fit"],
  ]),
  timestamps: new Map([
    ["HH:mm", "14:05"],
    ["HH:mm:ss", "14:05:09"],
    ["h:mm a", " 2:05 PM"],
    ["none", "no time on chat lines"],
  ]),
  ctcpTime: new Map([
    ["utc", "the time in UTC"],
    ["local", "your own time, which tells your time zone"],
  ]),
  ascii: new Map<unknown, string>([
    [undefined, "honk decides from TERM"],
    [true, "only ASCII symbols, for a font or console without the others"],
    [false, "Unicode symbols, such as the dots and arrows"],
  ]),
  notifications: new Map<unknown, string>([
    [true, "honk finds what your terminal supports"],
    [false, "no desktop notifications"],
    ["osc9", "OSC 9, as iTerm2 shows them"],
    ["osc777", "OSC 777, as Ghostty, WezTerm and VTE terminals show them"],
    ["osc99", "OSC 99, as kitty, foot and zellij show them"],
  ]),
};

/**
 * The values Enter offers in a list under the row, each with what it does, for a
 * setting with a few fixed values. undefined for the others: a toggle, a number, text.
 *
 *   choiceList("joinPart", ctx) -> [{ value: "all", label: "all", help: "every join, part and quit line" }, ...]
 */
export function choiceList(key: SettingKey, ctx: SettingsContext): { value: unknown; label: string; help: string }[] | undefined {
  const help = CHOICE_HELP[key];
  const list = choicesOf(key);
  if (!help || !list) return undefined;
  return list.map((value) => ({ value, label: shownValue(key, value, ctx), help: help.get(value) ?? "" }));
}

/** True for a setting you change by typing: Enter opens a field for it. */
export function isTyped(key: SettingKey): boolean {
  return key === "highlights" || key === "linkCommand" || key === "proxy" || rangeOf(key) !== undefined;
}

/** The values Left and Right go through, from the table. undefined in the list is "left out". */
const choicesOf = (key: SettingKey): readonly unknown[] | undefined => (SETTINGS[key] as Setting<unknown>).choices;
/** The whole numbers Left and Right go through, from the table. */
const rangeOf = (key: SettingKey) => (SETTINGS[key] as Setting<unknown>).range;

/**
 * The value after one step of Left (-1) or Right (1), from the value in use. A list
 * wraps around; a number stops at its ends. undefined when Left and Right do nothing,
 * as for "highlights".
 *
 *   stepValue("density", "compact", 1)      -> "auto"
 *   stepValue("lagThreshold", 0, -1)        -> false   (never)
 */
export function stepValue(key: SettingKey, value: unknown, dir: 1 | -1): { value: unknown } | undefined {
  const list = choicesOf(key);
  if (list) {
    const at = list.findIndex((v) => v === value);
    // A value not in the list, such as a time format of your own: the first or the last.
    if (at === -1) return { value: list[dir === 1 ? 0 : list.length - 1] };
    return { value: list[(at + dir + list.length) % list.length] };
  }
  const range = rangeOf(key);
  if (!range) return undefined;
  if (key === "lagThreshold") {
    if (value === false) return dir === 1 ? { value: 0 } : undefined;
    if (value === 0 && dir === -1) return { value: false };
  }
  // From 1.5, Right goes to 2 and Left to 1.
  const n = typeof value === "number" ? (dir === 1 ? Math.floor(value) : Math.ceil(value)) : range.min;
  const next = Math.max(range.min, Math.min(range.max ?? Infinity, n + dir));
  return next === value ? undefined : { value: next };
}

/** `value`, or the default when it is left out. */
export function valueInEffect(key: SettingKey, value: unknown): unknown {
  return value ?? SETTINGS[key].default;
}

/**
 * A value as a row shows it. `value` undefined shows what honk does without the key.
 *
 *   shownValue("bell", true) -> "on"
 *   shownValue("highlights", ["honk", "deploy failed"]) -> "honk, deploy failed"
 */
export function shownValue(key: SettingKey, value: unknown, ctx: SettingsContext): string {
  const v = valueInEffect(key, value);
  switch (key) {
    case "theme":
      return ctx.themes.find((t) => t.id === v)?.name ?? String(v);
    case "ascii":
      return v === undefined ? "auto (from TERM)" : v ? "on" : "off";
    case "notifications":
      return v === true ? "on" : v === false ? "off" : `on, with ${String(v)}`;
    case "highlights":
      return (v as string[]).length === 0 ? "none" : (v as string[]).join(", ");
    case "linkCommand":
      return v === undefined ? "open or xdg-open" : v === false ? "off: a click opens nothing" : commandText(v as string[]);
    case "proxy":
      return v === undefined ? "none" : String(v);
    case "lagThreshold":
      return v === false ? "never" : v === 0 ? "always" : `above ${String(v)} s`;
    case "pasteConfirmLines":
      return v === 0 ? "never ask" : `more than ${String(v)} lines`;
    case "nickColumnMax":
      return `${String(v)} cells`;
    default:
      return typeof v === "boolean" ? (v ? "on" : "off") : String(v);
  }
}

/** A command as you type it: words with a space or a quote inside are JSON strings. */
function commandText(words: readonly string[]): string {
  return words.map((w) => (/[\s"]/.test(w) || w === "" ? JSON.stringify(w) : w)).join(" ");
}

/** The text a field opens with, for a setting you type. */
export function typedText(key: SettingKey, value: unknown): string {
  value = valueInEffect(key, value);
  if (value === undefined) return "";
  if (key === "highlights") return (value as string[]).join(", ");
  if (key === "linkCommand") return value === false ? "false" : commandText(value as string[]);
  return String(value);
}

/** What a field of `key` asks for, shown before you type. */
export function typedHint(key: SettingKey): string {
  switch (key) {
    case "highlights":
      return "words, with commas between: honk, deploy failed";
    case "linkCommand":
      return 'a command, such as open -a Safari; false: no command; empty: the default';
    case "proxy":
      return "a URL, such as socks5h://127.0.0.1:9050; empty: none";
    case "lagThreshold":
      return "seconds, such as 1.5; false: never";
    default:
      return "a whole number";
  }
}

/**
 * The value of the text typed in a field, or why it can't be one. Empty text is
 * undefined: the key leaves the file. readConfig's check runs on save as well.
 *
 *   parseTyped("highlights", "honk, deploy failed") -> { value: ["honk", "deploy failed"] }
 *   parseTyped("nickColumnMax", "wide")             -> { error: "a whole number, not wide" }
 */
export function parseTyped(key: SettingKey, text: string): { value: unknown } | { error: string } {
  const t = text.trim();
  if (t === "") return { value: undefined };
  switch (key) {
    case "highlights":
      return {
        value: t
          .split(",")
          .map((w) => w.trim())
          .filter((w) => w !== ""),
      };
    case "linkCommand":
      if (t === "false") return { value: false };
      return parseCommand(t);
    case "proxy":
      return { value: t };
    case "lagThreshold": {
      if (t === "false") return { value: false };
      const n = Number(t);
      return Number.isFinite(n) ? { value: n } : { error: `a number of seconds, or false, not ${t}` };
    }
    default: {
      const n = Number(t);
      return Number.isInteger(n) ? { value: n } : { error: `a whole number, not ${t}` };
    }
  }
}

/** Words split on spaces; a word in double quotes keeps its spaces, as commandText writes it. */
function parseCommand(text: string): { value: string[] } | { error: string } {
  const words: string[] = [];
  const word = /"((?:[^"\\]|\\.)*)"|(\S+)/g;
  for (const m of text.matchAll(word)) {
    if (m[1] === undefined) {
      words.push(m[2]!);
      continue;
    }
    try {
      words.push(JSON.parse(`"${m[1]}"`) as string);
    } catch {
      return { error: `a word in quotes that is not valid: ${m[0]}` };
    }
  }
  return { value: words };
}

/** Words a title writes in capitals. */
const TITLE_WORDS: Readonly<Record<string, string>> = { ctcp: "CTCP", ascii: "ASCII" };

/**
 * A setting's name as a row shows it, as VS Code shows "editor.fontSize" as "Font Size".
 * The key, as the config file has it, shows under the list.
 *
 *   settingTitle("joinPart")    -> "Join part"
 *   settingTitle("ctcpReplies") -> "CTCP replies"
 */
export function settingTitle(key: SettingKey): string {
  const words = key.replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`).split(" ");
  const title = words.map((w) => TITLE_WORDS[w] ?? w).join(" ");
  return title.charAt(0).toUpperCase() + title.slice(1);
}

/**
 * `text` in lines of at most `width` cells, broken between words. A word longer than a
 * line gets a line of its own and is cut by the row.
 *
 *   wrapWords("the deploy failed again", 10) -> ["the deploy", "failed", "again"]
 */
export function wrapWords(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter((w) => w !== "")) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines;
}

/** One line of the list: a section's name, or a setting with the letters the query matched. */
export type SettingsLine = { kind: "group"; name: string } | { kind: "setting"; key: SettingKey; positions?: readonly number[] };

/**
 * The lines of the list for `query`: every setting under its section when nothing is
 * typed, else the settings whose title, key or help matches, best first, with no
 * sections. A match in the title ranks first; its letters are in `positions`.
 */
export function settingsLines(query: string, descriptionOf: (key: SettingKey) => string): SettingsLine[] {
  const q = query.trim();
  if (!q) return SETTING_GROUPS.flatMap((g) => [{ kind: "group", name: g.name } as const, ...g.keys.map((key) => ({ kind: "setting", key }) as const)]);
  const keys = SETTING_GROUPS.flatMap((g) => g.keys);
  const ranked = rankMatches(q, keys, (key) => [settingTitle(key), `${key} ${descriptionOf(key)}`], shorterFirst(settingTitle));
  return ranked.map(({ item, match }) => ({
    kind: "setting",
    key: item,
    // Positions past the title are in the key or the help: the row marks only the title's.
    positions: match.positions.filter((p) => p < settingTitle(item).length),
  }));
}

/**
 * What a row says next to the value, when it says anything: a flag that wins for this
 * run, or a saved value that waits for the next start.
 */
export function rowNote(key: SettingKey, file: SettingValues, inUse: SettingValues, flagged: readonly SettingKey[]): string | undefined {
  if (flagged.includes(key)) return "a flag on the command line sets this until honk restarts";
  const waits = SETTING_SCOPE[key] === "start";
  if (waits && !Bun.deepEquals(valueInEffect(key, file[key]), valueInEffect(key, inUse[key]))) return "after a restart";
  return undefined;
}

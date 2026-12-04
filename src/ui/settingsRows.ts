// What the settings screen shows for each setting, and how a key changes it. Pure
// functions, so the screen (SettingsView.tsx) only draws and reads keys:
//
//   shownValue("joinPart", undefined) -> "all"            the default, dimmed
//   stepValue("joinPart", "all", 1)   -> "smart"          Right on the row
//   parseTyped("highlights", "honk, deploy failed") -> { value: ["honk", "deploy failed"] }

import { NOTIFICATION_PROTOCOLS } from "../notifyProtocol.ts";
import { NICK_COL_MAX_LIMIT, NICK_COL_MIN, SETTINGS, type SettingKey, type SettingValues } from "../settings.ts";
import { CTCP_TIMES, DENSITIES, JOIN_PART_MODES } from "../types.ts";
import { matchLabel, type FuzzyMatch } from "./fuzzy.ts";
import { TIME_FORMATS } from "./timeFormat.ts";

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

/**
 * The values Left and Right go through, in order. undefined is "left out": the key
 * leaves the file. A setting that takes any text has none.
 */
function choices(key: SettingKey, ctx: SettingsContext): readonly unknown[] | undefined {
  switch (key) {
    case "theme":
      return ctx.themes.map((t) => t.id);
    case "joinPart":
      return JOIN_PART_MODES;
    case "density":
      return DENSITIES;
    case "timestamps":
      return TIME_FORMATS;
    case "ctcpTime":
      return CTCP_TIMES;
    case "ascii":
      // Left out, honk decides from TERM.
      return [undefined, true, false];
    case "notifications":
      return [true, false, ...NOTIFICATION_PROTOCOLS];
    default:
      return typeof SETTINGS[key].default === "boolean" ? [false, true] : undefined;
  }
}

/** The whole numbers a setting takes, for Left and Right. */
const NUMBERS: Partial<Record<SettingKey, { min: number; max?: number }>> = {
  nickColumnMax: { min: NICK_COL_MIN, max: NICK_COL_MAX_LIMIT },
  pasteConfirmLines: { min: 0 },
  lagThreshold: { min: 0 },
};

/** True for a setting you change by typing: Enter opens a field for it. */
export function isTyped(key: SettingKey): boolean {
  return key === "highlights" || key === "linkCommand" || key === "proxy" || key in NUMBERS;
}

/**
 * The value after one step of Left (-1) or Right (1), from the value in use. A list
 * wraps around; a number stops at its ends. undefined when Left and Right do nothing,
 * as for "highlights".
 *
 *   stepValue("density", "compact", 1)      -> "auto"
 *   stepValue("lagThreshold", 0, -1)        -> false   (never)
 */
export function stepValue(key: SettingKey, value: unknown, dir: 1 | -1, ctx: SettingsContext): { value: unknown } | undefined {
  const list = choices(key, ctx);
  if (list) {
    const at = list.findIndex((v) => v === value);
    // A value not in the list, such as a time format of your own: the first or the last.
    if (at === -1) return { value: list[dir === 1 ? 0 : list.length - 1] };
    return { value: list[(at + dir + list.length) % list.length] };
  }
  const range = NUMBERS[key];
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

/** One line of the list: a section's name, or a setting. */
export type SettingsLine = { kind: "group"; name: string } | { kind: "setting"; key: SettingKey; match?: FuzzyMatch };

/**
 * The lines of the list for `query`: every setting under its section when nothing is
 * typed, else the settings whose name or help matches, best first, with no sections.
 */
export function settingsLines(query: string, descriptionOf: (key: SettingKey) => string): SettingsLine[] {
  const q = query.trim();
  if (!q) return SETTING_GROUPS.flatMap((g) => [{ kind: "group", name: g.name } as const, ...g.keys.map((key) => ({ kind: "setting", key }) as const)]);
  const found: { key: SettingKey; match: FuzzyMatch }[] = [];
  for (const g of SETTING_GROUPS) {
    for (const key of g.keys) {
      const match = matchLabel(q, key, descriptionOf(key));
      if (match) found.push({ key, match });
    }
  }
  return found.sort((a, b) => b.match.score - a.match.score).map(({ key, match }) => ({ kind: "setting", key, match }));
}

/**
 * What a row says next to the value, when it says anything: a flag that wins for this
 * run, or a saved value that waits for the next start.
 */
export function rowNote(key: SettingKey, file: SettingValues, inUse: SettingValues, flagged: readonly SettingKey[], waits: boolean): string | undefined {
  if (flagged.includes(key)) return "a flag on the command line sets this until honk restarts";
  if (waits && !Bun.deepEquals(valueInEffect(key, file[key]), valueInEffect(key, inUse[key]))) return "after a restart";
  return undefined;
}

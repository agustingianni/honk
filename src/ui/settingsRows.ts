// What the settings screen shows for each setting, and how a key changes it. Pure
// functions, so the screen (SettingsView.tsx) only draws and reads keys:
//
//   settingTitle("joinPart")          -> "Join part"      the row's name
//   shownValue("joinPart", undefined) -> "all"            the default, dimmed
//   stepValue("joinPart", "all", 1)   -> "smart"          Right on the row
//   parseTyped("highlights", "honk, deploy failed") -> { value: ["honk", "deploy failed"] }

import type { Choice } from "../schemaParts.ts";
import { type Control, SETTING_GROUPS, SETTING_KEYS, settingOf, SETTINGS, type SettingKey, type SettingValues, valueInEffect } from "../settings.ts";
import { rankMatches, shorterFirst } from "./fuzzy.ts";

/** The screen's sections, in order, each with its settings in the order of SETTINGS. A section with none is left out. */
const SECTIONS: readonly { name: string; keys: readonly SettingKey[] }[] = SETTING_GROUPS.map((name) => ({
  name,
  keys: SETTING_KEYS.filter((key) => SETTINGS[key].group === name),
})).filter((section) => section.keys.length > 0);

/** What the screen needs besides the table: the themes there are, by id, with their names. */
export interface SettingsContext {
  themes: readonly { id: string; name: string }[];
}

/** How the screen edits `key`, from the table: a checkbox, a list, a number, text or the theme picker. */
export const controlOf = (key: SettingKey): Control => settingOf(key).control;

/**
 * The values Enter offers in a list under the row, each with what it does, for a
 * setting with a few fixed values. undefined for the others: a checkbox, a number, text.
 *
 *   choiceList("joinPart", ctx) -> [{ value: "all", label: "all", help: "every join, part and quit line" }, ...]
 */
export function choiceList(key: SettingKey, ctx: SettingsContext): { value: unknown; label: string; help: string }[] | undefined {
  return choicesOf(key)?.map(({ value, help }) => ({ value, label: shownValue(key, value, ctx), help }));
}

/** The values of a list, with their help, from the table. undefined for the other controls. */
function choicesOf(key: SettingKey): readonly Choice[] | undefined {
  const control = controlOf(key);
  return control.kind === "list" ? control.choices : undefined;
}

/**
 * The value after one step of Left (-1) or Right (1), from the value in use. A list
 * wraps around; a number stops at its ends. undefined when Left and Right do nothing,
 * as for "highlights".
 *
 *   stepValue("density", "compact", 1)      -> "auto"
 *   stepValue("lagThreshold", 0, -1)        -> false   (never)
 */
export function stepValue(key: SettingKey, value: unknown, dir: 1 | -1): { value: unknown } | undefined {
  const control = controlOf(key);
  const list = control.kind === "checkbox" ? [false, true] : choicesOf(key)?.map((c) => c.value);
  if (list) {
    const at = list.findIndex((v) => v === value);
    // A value not in the list, such as a time format of your own: the first or the last.
    if (at === -1) return { value: list[dir === 1 ? 0 : list.length - 1] };
    return { value: list[(at + dir + list.length) % list.length] };
  }
  if (control.kind !== "number") return undefined;
  if (control.orFalse) {
    if (value === false) return dir === 1 ? { value: control.min } : undefined;
    if (value === control.min && dir === -1) return { value: false };
  }
  // From 1.5, Right goes to 2 and Left to 1.
  const n = typeof value === "number" ? (dir === 1 ? Math.floor(value) : Math.ceil(value)) : control.min;
  const next = Math.max(control.min, Math.min(control.max ?? Infinity, n + dir));
  return next === value ? undefined : { value: next };
}

/**
 * A value as a row shows it. `value` undefined shows what honk does without the key.
 * The setting's own `show` decides when it has one, else its control:
 *
 *   shownValue("bell", true) -> "on"
 *   shownValue("highlights", ["honk", "deploy failed"]) -> "honk, deploy failed"
 *   shownValue("nickColumnMax", undefined) -> "16 cells"     (its own show)
 */
export function shownValue(key: SettingKey, value: unknown, ctx: SettingsContext): string {
  // The value is from the config, which readConfig checked, or one of the control's own values.
  const v: unknown = valueInEffect(key, value as SettingValues[SettingKey]);
  const { show, control } = settingOf(key);
  const own = show?.(v);
  if (own !== undefined) return own;
  if (control.kind === "picker") return ctx.themes.find((t) => t.id === v)?.name ?? String(v);
  // Text shows as you type it, and as "none" when there is none.
  if (control.kind === "text") return v === undefined || (Array.isArray(v) && v.length === 0) ? "none" : typedText(key, v);
  return typeof v === "boolean" ? (v ? "on" : "off") : String(v);
}

/** The text a field opens with, for a setting you type: the value in effect, as you would type it. */
export function typedText(key: SettingKey, value: unknown): string {
  value = valueInEffect(key, value as SettingValues[SettingKey]);
  if (value === undefined) return "";
  if (value === false) return "false";
  const control = controlOf(key);
  if (control.kind === "text" && control.of === "words") return (value as string[]).join(", ");
  if (control.kind === "text" && control.of === "command") return commandText(value as string[]);
  return String(value);
}

/**
 * What a field of `key` asks for, shown before you type, from its control:
 *
 *   typedHint("highlights")   -> "words, with commas between: honk, deploy failed"
 *   typedHint("lagThreshold") -> "seconds, such as 1.5; false: never"
 */
export function typedHint(key: SettingKey): string {
  return hintFor(controlOf(key));
}

/** What a field of a text or number control asks for. */
export function hintFor(control: Control): string {
  const orFalse = "orFalse" in control && control.orFalse;
  if (control.kind === "number") return (control.seconds ? "seconds, such as 1.5" : "a whole number") + (orFalse ? "; false: never" : "");
  if (control.kind !== "text") return "";
  switch (control.of) {
    case "words":
      return `words, with commas between: ${control.example}`;
    case "command":
      return `a command, such as ${control.example}${orFalse ? "; false: no command" : ""}; empty: the default`;
    case "url":
      return `a URL, such as ${control.example}; empty: none`;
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
  return parseFor(controlOf(key), text);
}

/** The value of text typed in a field of a text or number control. A setting with no such control takes the text as it is. */
export function parseFor(control: Control, text: string): { value: unknown } | { error: string } {
  const t = text.trim();
  if (t === "") return { value: undefined };
  if ("orFalse" in control && control.orFalse && t === "false") return { value: false };
  if (control.kind === "number") {
    const n = Number(t);
    if (control.seconds) return Number.isFinite(n) ? { value: n } : { error: `a number of seconds${control.orFalse ? ", or false" : ""}, not ${t}` };
    return Number.isInteger(n) ? { value: n } : { error: `a whole number${control.orFalse ? ", or false" : ""}, not ${t}` };
  }
  if (control.kind === "text" && control.of === "words") {
    return {
      value: t
        .split(",")
        .map((w) => w.trim())
        .filter((w) => w !== ""),
    };
  }
  if (control.kind === "text" && control.of === "command") return parseCommand(t);
  return { value: t };
}

/**
 * A command as you type it: words with a space or a quote inside are JSON strings.
 *
 *   commandText(["open", "-a", "Google Chrome"]) -> 'open -a "Google Chrome"'
 */
function commandText(words: readonly string[]): string {
  return words.map((w) => (/[\s"]/.test(w) || w === "" ? JSON.stringify(w) : w)).join(" ");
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
  return TITLES[key];
}

const TITLES = Object.fromEntries(
  Object.keys(SETTINGS).map((key) => {
    const title = key
      .replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`)
      .split(" ")
      .map((w) => TITLE_WORDS[w] ?? w)
      .join(" ");
    return [key, title.charAt(0).toUpperCase() + title.slice(1)];
  }),
) as Record<SettingKey, string>;

/** The values of a setting with a few values and what each does, for the search: "all every join, part and quit line smart ...". */
function choicesText(key: SettingKey): string {
  return (choicesOf(key) ?? []).map(({ value, help }) => `${value === undefined ? "" : String(value)} ${help}`).join(" ");
}

/** One line of the list: a section's name, or a setting with the letters the query matched. */
export type SettingsLine = { kind: "group"; name: string } | { kind: "setting"; key: SettingKey; positions?: readonly number[] };

/**
 * The lines of the list for `query`: every setting under its section when nothing is
 * typed, else the settings whose title, key, help, or a value and its help matches, best first, with no
 * sections. A match in the title ranks first; its letters are in `positions`.
 */
export function settingsLines(query: string, descriptionOf: (key: SettingKey) => string): SettingsLine[] {
  const q = query.trim();
  if (!q) return SECTIONS.flatMap((g) => [{ kind: "group", name: g.name } as const, ...g.keys.map((key) => ({ kind: "setting", key }) as const)]);
  const keys = SECTIONS.flatMap((g) => g.keys);
  const ranked = rankMatches(q, keys, (key) => [settingTitle(key), `${key} ${descriptionOf(key)} ${choicesText(key)}`], shorterFirst(settingTitle));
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
  const waits = SETTINGS[key].scope === "start";
  if (waits && !Bun.deepEquals(valueInEffect(key, file[key]), valueInEffect(key, inUse[key]))) return "after a restart";
  return undefined;
}

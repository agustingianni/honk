// The settings of the config file that hold one value at the top level, such as
// "joinPart" or "bell". Each one says, in one place:
//
//   - its JSON Schema, which honk.schema.json and an editor show,
//   - its default, the value honk uses when the key is left out,
//   - how readConfig checks it, and the error a wrong value gets:
//
//       config.json: "joinPart" must be one of "all", "smart", "none", not "some"
//
//   - how the settings screen edits it (its control, which also decides how a typed
//     value parses and shows), and its section there,
//   - where /reload applies it (its scope), and its command line flag, if any.
//
// The keys that hold an object ("logs", "dcc", "images", "keys") and "servers" still
// have their own readers in config.ts. A new top-level setting goes here, and nowhere
// else for the screen; configSchema.test.ts fails until it does.

import { checkCommand, ConfigError, oneOf as checkOneOf, readHighlights, readProxy } from "./configValues.ts";
import { NOTIFICATION_PROTOCOLS } from "./notifyProtocol.ts";
import { bool, type Choice, choiceWithHelp, command, nonBlank, proxy, type Schema, withHelp, words } from "./schemaParts.ts";
import { DEFAULT_THEME_ID, builtinThemes } from "./themes/index.ts";
import { CTCP_TIMES, DENSITIES, JOIN_PART_MODES, type AppConfig, type AppDisplay } from "./types.ts";
import { DEFAULT_TIME_FORMAT, formatTime, TIME_FORMATS } from "./ui/timeFormat.ts";

/** One setting of the config file. */
export interface Setting<T, D extends T | undefined = T | undefined> {
  /** The JSON Schema of its value, without the null that honk also takes. */
  schema(): Schema;
  /** The value when the key is left out. undefined when honk decides, as "ascii" does from TERM. */
  default: D;
  /**
   * The value, checked: `value` is never undefined or null, which count as left out.
   * Throws a ConfigError that names the file and the key.
   */
  read(path: string, key: string, value: unknown): T | undefined;
  /** How the settings screen edits it, and so how it parses and shows a typed value. */
  control: Control;
  /** Where /reload applies it: see SettingScope. */
  scope: SettingScope;
  /** The section of the settings screen it is in. */
  group: SettingGroup;
  /** The type of the command line flag that sets it for one run, as --theme nord or --no-mouse. */
  flag?: "boolean" | "string";
  /**
   * How a row shows the value in effect, for a setting whose words its control can't
   * know, such as "16 cells" or "never ask". Without it, or when it returns undefined,
   * the control decides.
   */
  show?(value: T | D): string | undefined;
}

/**
 * Where /reload applies a setting while honk runs: "core" in IrcManager.applySetting,
 * "client" in reloadLiveSettings (src/clientSettings.ts), and "start" only when honk
 * starts, so /reload names it as waiting:
 *
 *   "title" changes when honk starts again.
 */
export type SettingScope = "core" | "client" | "start";

/** The sections of the settings screen, in order. A section lists its settings in the order of SETTINGS. */
export const SETTING_GROUPS = ["Look", "Chat", "Alerts", "Network"] as const;
export type SettingGroup = (typeof SETTING_GROUPS)[number];

/** A Setting as the helpers below make it: `setting` adds where it goes. */
type Base<T, D extends T | undefined> = Omit<Setting<T, D>, "scope" | "group" | "flag" | "show">;

/**
 * The setting `base`, with where it goes and how it shows. `show` takes the setting's
 * own values, so one written for another type does not compile:
 *
 *   setting(trueOrFalse(false, "..."), { scope: "client", group: "Alerts" })
 */
function setting<T, D extends T | undefined>(
  base: Base<T, D>,
  where: Pick<Setting<T, D>, "scope" | "group" | "flag" | "show">,
): Setting<T, D> {
  return { ...base, ...where };
}

/**
 * How the settings screen edits a setting, the one thing it reads to decide:
 *
 *   checkbox  on or off                                                  "bell"
 *   list      one of `choices`                                           "joinPart"
 *   number    a number from `min` to `max`, or false with `orFalse`      "nickColumnMax", "lagThreshold"
 *   text      text you type, read as `of`                                "highlights"
 *   picker    a theme from the theme picker                              "theme"
 *
 * A list's `choices` are its values in order, each with what it does; the schema gives
 * the help to the editor too. A number takes whole numbers, or with `seconds` a number
 * of seconds such as 1.5. A value undefined is the key left out.
 */
export type Control =
  | { kind: "checkbox" }
  | { kind: "list"; choices: readonly Choice[] }
  | { kind: "number"; min: number; max?: number; orFalse?: true; seconds?: true }
  | { kind: "text"; of: "words" | "url"; example: string }
  | { kind: "text"; of: "command"; example: string; orFalse?: true }
  | { kind: "picker" };
// A "text" control's `of` says how the screen parses the text, and `example` is typed
// text, which the empty field shows. A command may also be false, with `orFalse`:
//
//   words    words with commas between   "honk, deploy failed"      -> ["honk", "deploy failed"]
//   command  a command and its words     'open -a "Google Chrome"'  -> ["open", "-a", "Google Chrome"]
//   url      one URL                     "socks5h://127.0.0.1:9050"

/**
 * A setting whose value passes `isValid`, else a ConfigError that says what it must be:
 *
 *   checked(control, ..., isBoolean, "true or false") on "yes"
 *     -> config.json: "bell" must be true or false, not "yes"
 */
function checked<T, D extends T | undefined>(
  control: Control,
  schema: () => Schema,
  def: D,
  isValid: (value: unknown) => value is T,
  mustBe: string,
): Base<T, D> {
  return {
    control,
    schema,
    default: def,
    read(path, key, value) {
      if (!isValid(value)) throw new ConfigError(`${path}: "${key}" must be ${mustBe}, not ${JSON.stringify(value)}`);
      return value;
    },
  };
}

const isBoolean = (v: unknown): v is boolean => typeof v === "boolean";

/**
 * A setting that is true or false. With `choices`, the values with their help, it has a
 * list of them instead of a checkbox, as "ascii" has for its third value, left out.
 */
function trueOrFalse<D extends boolean | undefined>(def: D, description: string, choices?: readonly Choice<boolean | undefined>[]): Base<boolean, D> {
  const control: Control = choices ? { kind: "list", choices } : { kind: "checkbox" };
  return checked(control, () => (choices ? choiceWithHelp(choices, description) : bool(description)), def, isBoolean, "true or false");
}

/**
 * A setting that takes one of a few strings, each with its help:
 *
 *   oneOf(["utc", "local"], { utc: "the time in UTC", local: "your own time" }, "utc", "The time.")
 */
function oneOf<T extends string, D extends T>(values: readonly T[], help: Readonly<Record<T, string>>, def: D, description: string): Base<T, D> {
  const choices = withHelp(values, help);
  return {
    control: { kind: "list", choices },
    schema: () => choiceWithHelp(choices, description),
    default: def,
    read: (path, key, value) => checkOneOf(path, key, values, value),
  };
}

/** `mustBe` is the end of the error, "a whole number from 8 to 32" when left out. */
function wholeNumber<D extends number>(
  { min, max, mustBe = `a whole number from ${min} to ${max}` }: { min: number; max?: number; mustBe?: string },
  def: D,
  description: string,
): Base<number, D> {
  const isValid = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= min && (max === undefined || (v as number) <= max);
  const schema = () => ({ type: "integer", minimum: min, ...(max === undefined ? {} : { maximum: max }), description });
  return checked({ kind: "number", min, max }, schema, def, isValid, mustBe);
}

/** The fewest cells "nickColumnMax" takes. */
export const NICK_COL_MIN = 8;
/** The most cells "nickColumnMax" takes. */
export const NICK_COL_MAX_LIMIT = 32;
/** "density": "auto" drops the padding on a screen with fewer rows than this. */
export const COMPACT_BELOW_ROWS = 30;

/** "hideTimeBelow" when left out: a phone held upright has fewer columns, a laptop more. */
export const HIDE_TIME_BELOW_DEFAULT = 60;

const NICK_COL_MAX_DEFAULT = 16;
const PASTE_CONFIRM_LINES_DEFAULT = 5;
const LAG_THRESHOLD_DEFAULT = 1;

const NOTIFICATION_CHOICES: readonly Choice[] = [
  { value: true, help: "honk finds what your terminal supports" },
  { value: false, help: "no desktop notifications" },
  ...withHelp(NOTIFICATION_PROTOCOLS, {
    osc9: "OSC 9, as iTerm2 shows them",
    osc777: "OSC 777, as Ghostty, WezTerm and VTE terminals show them",
    osc99: "OSC 99, as kitty, foot and zellij show them",
  }),
];

/** Each time format with 14:05:09 in it: "14:05", "14:05:09", "2:05 PM". */
const TIMESTAMP_CHOICES: readonly Choice[] = TIME_FORMATS.map((f) => ({
  value: f,
  help: f === "none" ? "no time on chat lines" : formatTime(new Date(2000, 0, 1, 14, 5, 9), f).trimStart(),
}));

/**
 * The settings, by section of the settings screen and in its order there, which is the
 * order honk.schema.json lists them in too.
 */
export const SETTINGS = {
  // Look
  theme: setting(
    {
      // 65 themes are too many to step through and save one by one: the picker shows each.
      control: { kind: "picker" },
      schema: () => ({
        anyOf: [{ enum: builtinThemes().map((t) => t.id) }, { type: "string" }],
        description: `The color theme, such as "nord". A theme file in ~/.config/honk/themes/ adds its own name. Default: "${DEFAULT_THEME_ID}".`,
      }),
      default: DEFAULT_THEME_ID,
      // A name honk does not know is kept: startup warns and uses the default theme.
      read: (_path: string, _key: string, value: unknown) => (typeof value === "string" ? value : undefined),
    },
    { scope: "client", group: "Look", flag: "string" },
  ),
  density: setting(
    oneOf(
      DENSITIES,
      {
        auto: `compact below ${COMPACT_BELOW_ROWS} rows, else comfortable`,
        comfortable: "a row of padding around the headers and bars",
        compact: "no padding, so more chat lines fit",
      },
      "auto",
      'A row of padding around the headers and bars. "auto" when left out.',
    ),
    { scope: "client", group: "Look" },
  ),
  // The schema names the formats, but any string passes: startup warns about one it
  // does not know and uses the default (selectTimeFormat).
  timestamps: setting(
    checked(
      { kind: "list", choices: TIMESTAMP_CHOICES },
      () => choiceWithHelp(TIMESTAMP_CHOICES, `The time on each chat line. "${DEFAULT_TIME_FORMAT}" when left out.`),
      DEFAULT_TIME_FORMAT,
      (v): v is string => typeof v === "string",
      `a format such as "${DEFAULT_TIME_FORMAT}"`,
    ),
    { scope: "client", group: "Look", flag: "string" },
  ),
  hideTimeBelow: setting(
    wholeNumber(
      { min: 0, max: 1000 },
      HIDE_TIME_BELOW_DEFAULT,
      `A terminal narrower than this many columns, such as a phone held upright, shows no time on chat lines, and a time divider after 15 quiet minutes instead. 0 always shows the time. ${HIDE_TIME_BELOW_DEFAULT} when left out.`,
    ),
    { scope: "client", group: "Look", show: (v) => (v === 0 ? "never" : `${v} columns`) },
  ),
  nickColumnMax: setting(
    wholeNumber(
      { min: NICK_COL_MIN, max: NICK_COL_MAX_LIMIT },
      NICK_COL_MAX_DEFAULT,
      `The most cells the nick column takes. ${NICK_COL_MAX_DEFAULT} when left out.`,
    ),
    { scope: "client", group: "Look", show: (v) => `${v} cells` },
  ),
  colorNamesInText: setting(
    trueOrFalse(true, "Draw the nicks and channel names in a message in their colors. True when left out."),
    { scope: "client", group: "Look" },
  ),
  ascii: setting(
    trueOrFalse(undefined, "Draw only ASCII symbols. When left out, honk decides from TERM.", [
      { value: undefined, help: "honk decides from TERM" },
      { value: true, help: "only ASCII symbols, for a font or console without the others" },
      { value: false, help: "Unicode symbols, such as the dots and arrows" },
    ]),
    {
      scope: "client",
      group: "Look",
      flag: "boolean",
      show: (v) => (v === undefined ? "auto (from TERM)" : v ? "on" : "off"),
    },
  ),
  // The settings screen steps it in whole seconds, and from 0 to false (never).
  lagThreshold: setting(
    checked(
      { kind: "number", min: 0, orFalse: true, seconds: true },
      () => ({
        anyOf: [{ type: "number", minimum: 0 }, { const: false }],
        description: `Show the lag in the status bar when it is above this many seconds. ${LAG_THRESHOLD_DEFAULT} when left out; 0 always; false never.`,
      }),
      LAG_THRESHOLD_DEFAULT as number | false,
      (v): v is number | false => v === false || (typeof v === "number" && v >= 0),
      "a number of seconds, such as 1, or false",
    ),
    { scope: "client", group: "Look", show: (v) => (v === false ? "never" : v === 0 ? "always" : `above ${v} s`) },
  ),

  // Chat
  joinPart: setting(
    oneOf(
      JOIN_PART_MODES,
      {
        all: "every join, part and quit line",
        smart: "only of people who talked in the last 10 minutes",
        none: "no join, part or quit lines",
      },
      "all",
      'Which join, part and quit lines a channel shows. "all" when left out.',
    ),
    { scope: "client", group: "Chat" },
  ),
  highlights: setting(
    {
      control: { kind: "text", of: "words", example: "honk, deploy failed" },
      schema: () => words('Words that make a channel line a mention on every server, like your nick does, such as ["honk", "deploy failed"].', nonBlank),
      // Frozen: settingsInEffect gives this one array to every config without "highlights".
      default: Object.freeze([]) as unknown as string[],
      read: (path: string, _key: string, value: unknown) => readHighlights(path, value),
    },
    { scope: "core", group: "Chat" },
  ),
  pasteConfirmLines: setting(
    wholeNumber(
      { min: 0, mustBe: "a whole number from 0 up (0: never ask)" },
      PASTE_CONFIRM_LINES_DEFAULT,
      `A paste of more lines than this asks first. ${PASTE_CONFIRM_LINES_DEFAULT} when left out; 0 never asks.`,
    ),
    { scope: "client", group: "Chat", show: (v) => (v === 0 ? "never ask" : `more than ${v} lines`) },
  ),
  countBotUnread: setting(
    trueOrFalse(true, "Count a bot's lines in the unread count. True when left out."),
    { scope: "core", group: "Chat" },
  ),
  sendTyping: setting(
    trueOrFalse(false, "Send typing notices to the channel or DM you type in. Off when left out."),
    { scope: "core", group: "Chat" },
  ),
  mouse: setting(
    trueOrFalse(true, "Clicks, the hand pointer and wheel scrolling. On unless false. Off, a plain drag selects text in the terminal."),
    { scope: "client", group: "Chat", flag: "boolean" },
  ),
  linkCommand: setting(
    {
      control: { kind: "text", of: "command", example: "open -a Safari", orFalse: true },
      schema: () => ({
        anyOf: [command(), { const: false }],
        description: 'The command a clicked link opens with, such as ["/usr/bin/open", "-a", "Safari"]; honk adds the URL. false: a click opens nothing. Left out: open or xdg-open.',
      }),
      default: undefined,
      read(path: string, key: string, value: unknown): string[] | false {
        if (value === false) return false;
        checkCommand(path, key, '["/usr/bin/open", "-a", "Safari"]', value, ", or false");
        return value as string[];
      },
    },
    {
      scope: "client",
      group: "Chat",
      show: (v) => (v === undefined ? "open or xdg-open" : v === false ? "off: a click opens nothing" : undefined),
    },
  ),

  // Alerts
  notifications: setting(
    {
      control: { kind: "list", choices: NOTIFICATION_CHOICES },
      schema: () =>
        choiceWithHelp(NOTIFICATION_CHOICES, "Desktop notifications for mentions and DMs. On unless false. The name of an escape sequence, such as \"osc9\", forces it, for a terminal honk can't detect."),
      default: true,
      // Any value is kept: startup warns about one it does not know (parseNotificationSetting).
      read: (_path: string, _key: string, value: unknown) => value as boolean | string,
    },
    { scope: "start", group: "Alerts", show: (v) => (v === true ? "on" : v === false ? "off" : `on, with ${v}`) },
  ),
  bell: setting(
    trueOrFalse(false, "Ring the terminal bell for a mention or a DM you did not see. Off unless true."),
    { scope: "client", group: "Alerts" },
  ),
  title: setting(
    trueOrFalse(true, "Show the buffer on screen and the mentions waiting in the terminal title. On unless false."),
    { scope: "start", group: "Alerts" },
  ),
  programStatus: setting(
    trueOrFalse(true, "Tell the terminal (OSC 7501 program status) while a mention or a DM waits unread, so it can mark the tab. On unless false."),
    { scope: "start", group: "Alerts" },
  ),

  // Network
  ctcpReplies: setting(
    trueOrFalse(true, "Answer the CTCP queries VERSION, CLIENTINFO, PING and TIME. On unless false."),
    { scope: "core", group: "Network" },
  ),
  ctcpTime: setting(
    oneOf(
      CTCP_TIMES,
      { utc: "the time in UTC", local: "your own time, which tells your time zone" },
      "utc",
      'The time a CTCP TIME reply tells. "utc" when left out.',
    ),
    { scope: "core", group: "Network" },
  ),
  proxy: setting(
    {
      control: { kind: "text", of: "url", example: "socks5h://127.0.0.1:9050" },
      schema: () => proxy('A SOCKS5, HTTP or HTTPS proxy URL that every server without its own "proxy" connects through, such as "socks5h://127.0.0.1:9050" for Tor.'),
      default: undefined,
      read: (path: string, _key: string, value: unknown) => readProxy(path, value),
    },
    { scope: "core", group: "Network" },
  ),
} satisfies Record<string, Setting<unknown>>;

export type SettingKey = keyof typeof SETTINGS;

/** The value of each setting, as readConfig returns it: undefined for a key left out. */
export type SettingValues = Pick<AppConfig, SettingKey>;

/**
 * Each setting of `parsed`, the config file's JSON, checked. A key left out, or null,
 * is undefined: the code that uses it applies the default.
 *
 *   readSettings("config.json", { bell: true, joinPart: null }) -> { bell: true, joinPart: undefined, ... }
 */
export function readSettings(path: string, parsed: Record<string, unknown>): SettingValues {
  const out: Record<string, unknown> = {};
  for (const [key, setting] of Object.entries(SETTINGS) as [SettingKey, Setting<unknown>][]) {
    const value = parsed[key];
    out[key] = value === undefined || value === null ? undefined : setting.read(path, key, value);
  }
  return out as SettingValues;
}

/** The setting of `key`, as the Setting interface describes it. */
export const settingOf = (key: SettingKey): Setting<unknown> => SETTINGS[key];

/** The keys of SETTINGS, in their order. */
export const SETTING_KEYS = Object.keys(SETTINGS) as SettingKey[];

/**
 * `value`, or the default of `key` when it is left out:
 *
 *   valueInEffect("mouse", undefined) -> true
 */
export function valueInEffect<K extends SettingKey>(key: K, value: SettingValues[K] | null | undefined): SettingsInEffect[K] {
  return (value ?? SETTINGS[key].default) as SettingsInEffect[K];
}

/**
 * Each setting's value as honk uses it: the value set, else the default. A setting is
 * undefined only when its default is, as "ascii" is when honk decides from TERM.
 */
export type SettingsInEffect = { [K in SettingKey]: ReadonlyList<NonNullable<SettingValues[K]> | (typeof SETTINGS)[K]["default"]> };

/** An array as read-only, so no caller changes a default that every config shares. */
type ReadonlyList<T> = T extends readonly (infer U)[] ? readonly U[] : T;

/**
 * The settings of `values` with each default filled in:
 *
 *   settingsInEffect({ bell: true }) -> { bell: true, mouse: true, joinPart: "all", ascii: undefined, ... }
 */
export function settingsInEffect(values: Partial<SettingValues>): SettingsInEffect {
  return Object.fromEntries(SETTING_KEYS.map((key) => [key, valueInEffect(key, values[key])])) as SettingsInEffect;
}

/**
 * The settings whose value differs between `before` and `after`. A key left out counts
 * as its default, so leaving out "joinPart" and writing "all" are the same:
 *
 *   changedSettings({ bell: false }, { bell: true, joinPart: "all" }) -> ["bell"]
 */
export function changedSettings(before: Partial<SettingValues>, after: Partial<SettingValues>): SettingKey[] {
  const was = settingsInEffect(before);
  const now = settingsInEffect(after);
  return SETTING_KEYS.filter((key) => !Bun.deepEquals(was[key], now[key]));
}

/** The keys of AppDisplay, the settings App takes as one prop. */
export const DISPLAY_KEYS = ["nickColumnMax", "joinPart", "lagThreshold", "density", "pasteConfirmLines", "colorNamesInText"] as const satisfies readonly (keyof AppDisplay)[];

/**
 * The AppDisplay keys that `from` sets, and the defaults for the rest. Other fields of
 * `from` are left out, so it may be a whole config.
 */
export function appDisplay(from: Partial<AppDisplay>): AppDisplay {
  return Object.fromEntries(DISPLAY_KEYS.map((key) => [key, valueInEffect(key, from[key])])) as AppDisplay;
}

/** The AppDisplay of a config that sets none of its keys. */
export const DEFAULT_APP_DISPLAY: AppDisplay = appDisplay({});

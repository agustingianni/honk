// The settings of the config file that hold one value at the top level, such as
// "joinPart" or "bell". Each one says, in one place:
//
//   - its JSON Schema, which honk.schema.json and an editor show,
//   - its default, the value honk uses when the key is left out,
//   - how readConfig checks it, and the error a wrong value gets:
//
//       config.json: "joinPart" must be one of "all", "smart", "none", not "some"
//
// The keys that hold an object ("logs", "dcc", "images", "keys") and "servers" still
// have their own readers in config.ts. A new top-level setting goes here;
// configSchema.test.ts fails until it does.

import { checkCommand, ConfigError, readHighlights, readProxy } from "./configValues.ts";
import { NOTIFICATION_PROTOCOLS } from "./notifyProtocol.ts";
import { bool, choice, command, nonBlank, proxy, type Schema, words } from "./schemaParts.ts";
import { DEFAULT_THEME_ID, builtinThemes } from "./themes/index.ts";
import { CTCP_TIMES, DENSITIES, JOIN_PART_MODES, type AppDisplay } from "./types.ts";
import { DEFAULT_TIME_FORMAT, TIME_FORMATS } from "./ui/timeFormat.ts";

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
}

/**
 * A setting whose value passes `isValid`, else a ConfigError that says what it must be:
 *
 *   checked(..., isBoolean, "true or false") on "yes"
 *     -> config.json: "bell" must be true or false, not "yes"
 */
function checked<T, D extends T | undefined>(
  schema: () => Schema,
  def: D,
  isValid: (value: unknown) => value is T,
  mustBe: string,
): Setting<T, D> {
  return {
    schema,
    default: def,
    read(path, key, value) {
      if (!isValid(value)) throw new ConfigError(`${path}: "${key}" must be ${mustBe}, not ${JSON.stringify(value)}`);
      return value;
    },
  };
}

const isBoolean = (v: unknown): v is boolean => typeof v === "boolean";

function trueOrFalse<D extends boolean>(def: D, description: string): Setting<boolean, D> {
  return checked(() => bool(description), def, isBoolean, "true or false");
}

function oneOf<T extends string, D extends T>(values: readonly T[], def: D, description: string): Setting<T, D> {
  const isValid = (v: unknown): v is T => values.includes(v as T);
  return checked(() => choice(values, description), def, isValid, `one of ${values.map((v) => `"${v}"`).join(", ")}`);
}

function wholeNumber<D extends number>(min: number, max: number | undefined, def: D, mustBe: string, description: string): Setting<number, D> {
  const isValid = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= min && (max === undefined || (v as number) <= max);
  const schema = () => ({ type: "integer", minimum: min, ...(max === undefined ? {} : { maximum: max }), description });
  return checked(schema, def, isValid, mustBe);
}

/** The fewest cells "nickColumnMax" takes. */
export const NICK_COL_MIN = 8;
/** The most cells "nickColumnMax" takes. */
export const NICK_COL_MAX_LIMIT = 32;

const NICK_COL_MAX_DEFAULT = 16;
const PASTE_CONFIRM_LINES_DEFAULT = 5;
const LAG_THRESHOLD_DEFAULT = 1;

/** The settings, in the order honk.schema.json lists them. */
export const SETTINGS = {
  notifications: {
    schema: () => ({
      anyOf: [{ type: "boolean" }, { enum: [...NOTIFICATION_PROTOCOLS] }],
      description: 'Desktop notifications for mentions and DMs. On unless false. "osc9", "osc777" or "osc99" forces that escape sequence, for a terminal honk can\'t detect.',
    }),
    default: true,
    // Any value is kept: startup warns about one it does not know (parseNotificationSetting).
    read: (_path: string, _key: string, value: unknown) => value as boolean | string,
  },
  theme: {
    schema: () => ({
      anyOf: [{ enum: builtinThemes().map((t) => t.id) }, { type: "string" }],
      description: `The color theme, such as "nord". A theme file in ~/.config/honk/themes/ adds its own name. Default: "${DEFAULT_THEME_ID}".`,
    }),
    default: DEFAULT_THEME_ID,
    // A name honk does not know is kept: startup warns and uses the default theme.
    read: (_path: string, _key: string, value: unknown) => (typeof value === "string" ? value : undefined),
  },
  mouse: trueOrFalse(true, "Clicks, the hand pointer and wheel scrolling. On unless false. Off, a plain drag selects text in the terminal."),
  ascii: checked(() => bool("Draw only ASCII symbols. When left out, honk decides from TERM."), undefined, isBoolean, "true or false"),
  nickColumnMax: wholeNumber(
    NICK_COL_MIN,
    NICK_COL_MAX_LIMIT,
    NICK_COL_MAX_DEFAULT,
    `a whole number from ${NICK_COL_MIN} to ${NICK_COL_MAX_LIMIT}`,
    `The most cells the nick column takes. ${NICK_COL_MAX_DEFAULT} when left out.`,
  ),
  pasteConfirmLines: wholeNumber(
    0,
    undefined,
    PASTE_CONFIRM_LINES_DEFAULT,
    "a whole number from 0 up (0: never ask)",
    `A paste of more lines than this asks first. ${PASTE_CONFIRM_LINES_DEFAULT} when left out; 0 never asks.`,
  ),
  colorNamesInText: trueOrFalse(true, "Draw the nicks and channel names in a message in their colors. True when left out."),
  joinPart: oneOf(JOIN_PART_MODES, "all", 'Which join, part and quit lines a channel shows: "all" (the default), "smart" (only of people who talked in the last 10 minutes) or "none".'),
  density: oneOf(DENSITIES, "auto", 'A row of padding around the headers and bars: "comfortable" keeps it, "compact" drops it, "auto" (the default) drops it below 30 rows.'),
  // The schema names the formats, but any string passes: startup warns about one it
  // does not know and uses the default (selectTimeFormat).
  timestamps: checked(
    () => choice(TIME_FORMATS, `The time on each chat line. "${DEFAULT_TIME_FORMAT}" when left out.`),
    DEFAULT_TIME_FORMAT,
    (v): v is string => typeof v === "string",
    `a format such as "${DEFAULT_TIME_FORMAT}"`,
  ),
  highlights: {
    schema: () => words('Words that make a channel line a mention on every server, like your nick does, such as ["honk", "deploy failed"].', nonBlank),
    default: [] as string[],
    read: (path: string, _key: string, value: unknown) => readHighlights(path, value),
  },
  ctcpReplies: trueOrFalse(true, "Answer the CTCP queries VERSION, CLIENTINFO, PING and TIME. On unless false."),
  countBotUnread: trueOrFalse(true, "Count a bot's lines in the unread count. True when left out."),
  title: trueOrFalse(true, "Show the buffer on screen and the mentions waiting in the terminal title. On unless false."),
  bell: trueOrFalse(false, "Ring the terminal bell for a mention or a DM you did not see. Off unless true."),
  programStatus: trueOrFalse(true, "Tell the terminal (OSC 7501 program status) while a mention or a DM waits unread, so it can mark the tab. On unless false."),
  ctcpTime: oneOf(CTCP_TIMES, "utc", 'The time a CTCP TIME reply tells: "utc" (the default) or "local", which gives your time zone.'),
  linkCommand: {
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
  sendTyping: trueOrFalse(false, "Send typing notices to the channel or DM you type in. Off when left out."),
  lagThreshold: checked(
    () => ({
      anyOf: [{ type: "number", minimum: 0 }, { const: false }],
      description: `Show the lag in the status bar when it is above this many seconds. ${LAG_THRESHOLD_DEFAULT} when left out; 0 always; false never.`,
    }),
    LAG_THRESHOLD_DEFAULT as number | false,
    (v): v is number | false => v === false || (typeof v === "number" && v >= 0),
    "a number of seconds, such as 1, or false",
  ),
  proxy: {
    schema: () => proxy('A SOCKS5, HTTP or HTTPS proxy URL that every server without its own "proxy" connects through, such as "socks5h://127.0.0.1:9050" for Tor.'),
    default: undefined,
    read: (path: string, _key: string, value: unknown) => readProxy(path, value),
  },
} satisfies Record<string, Setting<unknown>>;

export type SettingKey = keyof typeof SETTINGS;

/** The value of each setting, as readConfig returns it: undefined for a key left out. */
export type SettingValues = { [K in SettingKey]?: NonNullable<ReturnType<(typeof SETTINGS)[K]["read"]>> };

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

/** The AppDisplay of a config that sets none of its keys. */
export const DEFAULT_APP_DISPLAY: AppDisplay = {
  nickColumnMax: SETTINGS.nickColumnMax.default,
  joinPart: SETTINGS.joinPart.default,
  lagThreshold: SETTINGS.lagThreshold.default,
  density: SETTINGS.density.default,
  pasteConfirmLines: SETTINGS.pasteConfirmLines.default,
  colorNamesInText: SETTINGS.colorNamesInText.default,
};

/**
 * The AppDisplay keys that `from` sets, and the defaults for the rest. Other fields of
 * `from` are left out, so it may be a whole config, or the state a hot reload keeps.
 */
export function appDisplay(from: Partial<AppDisplay>): AppDisplay {
  return {
    nickColumnMax: from.nickColumnMax ?? DEFAULT_APP_DISPLAY.nickColumnMax,
    joinPart: from.joinPart ?? DEFAULT_APP_DISPLAY.joinPart,
    lagThreshold: from.lagThreshold ?? DEFAULT_APP_DISPLAY.lagThreshold,
    density: from.density ?? DEFAULT_APP_DISPLAY.density,
    pasteConfirmLines: from.pasteConfirmLines ?? DEFAULT_APP_DISPLAY.pasteConfirmLines,
    colorNamesInText: from.colorNamesInText ?? DEFAULT_APP_DISPLAY.colorNamesInText,
  };
}

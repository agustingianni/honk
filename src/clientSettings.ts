// The settings the Client (the TUI) owns: it applies those whose scope is "client",
// keeps the "keys" of the config, and keeps the ones that wait for the next start. It
// saves its own settings from the settings screen and the theme picker. A setting whose
// scope is "core" is the Core's: the Client asks it to save one, and to /reload its part
// (see docs/adr/0008-a-core-and-clients.md):
//
//   "joinPart": "smart" in the file, then /reload -> the channel hides old joins at once
//   save("ctcpTime", "local")                     -> manager.saveCoreSetting("ctcpTime", "local")

import { flaggedSettings, flagValues, type LoadedConfig, readReloadable, settingsOf } from "./config.ts";
import { isFileProblem, nothingChanged } from "./configValues.ts";
import type { ClientReload, ReloadResult } from "./irc/manager.ts";
import { readKeys } from "./keyConfig.ts";
import type { KeyOverrides } from "./keys.ts";
import { appDisplay, changedSettings, DISPLAY_KEYS, SETTINGS, settingsInEffect, type SettingKey, type SettingValues } from "./settings.ts";
import { readSettingsFile, saveSettingInFile } from "./settingsFile.ts";
import { shownPath } from "./shownPath.ts";
import type { AppDisplay, MessageKind } from "./types.ts";
import { wantsAscii } from "./ui/glyphs.ts";
import { selectTimeFormat, type TimeFormat } from "./ui/timeFormat.ts";

type Env = Record<string, string | undefined>;
type Line = { text: string; kind: MessageKind };

/** The client's settings, as it uses them. */
export interface LiveSettings {
  display: AppDisplay;
  timeFormat: TimeFormat;
  /** "hideTimeBelow": the narrowest terminal that shows the time on chat lines. */
  hideTimeBelow: number;
  ascii: boolean;
  linkCommand: string[] | false | undefined;
  mouse: boolean;
  bell: boolean;
  /** The "theme" of the config, as written: the client finds it among its themes. */
  theme: string | undefined;
}

/**
 * The settings as the Client holds them. index.tsx keeps them in AppState.
 */
export interface ClientSettings {
  live: LiveSettings;
  /** The "keys" of the config, as last read. */
  keys: KeyOverrides;
  /**
   * The settings as the Client uses them now. One whose scope is "start" keeps the value
   * honk started with. Those whose scope is "core" are the Core's: see coreSettings.
   */
  inUse: SettingValues;
}

/**
 * The field of LiveSettings that each "client" setting changes. clientSettings.test.ts
 * checks that it names each of them.
 */
export const LIVE_FIELD: Partial<Record<SettingKey, keyof LiveSettings>> = {
  ...Object.fromEntries(DISPLAY_KEYS.map((key) => [key, "display"])),
  timestamps: "timeFormat",
  hideTimeBelow: "hideTimeBelow",
  ascii: "ascii",
  linkCommand: "linkCommand",
  mouse: "mouse",
  bell: "bell",
  theme: "theme",
};

const scoped = (keys: SettingKey[], scope: string) => keys.filter((key) => SETTINGS[key].scope === scope);

/** The settings `values`, as the client uses them. `env` decides "ascii" when they leave it out. */
export function liveSettings(values: SettingValues, env: Env): LiveSettings {
  const inEffect = settingsInEffect(values);
  return {
    display: appDisplay(values),
    timeFormat: selectTimeFormat(values.timestamps).format,
    hideTimeBelow: values.hideTimeBelow ?? SETTINGS.hideTimeBelow.default,
    ascii: wantsAscii(values.ascii, env),
    linkCommand: values.linkCommand,
    mouse: inEffect.mouse,
    bell: inEffect.bell,
    theme: values.theme,
  };
}

/**
 * The "keys" of `config`, checked. Throws a ConfigError that says what is wrong. With no
 * config file there are no keys, so the empty path is never shown.
 */
const keysOf = (config: LoadedConfig): KeyOverrides => readKeys(config.path ?? "", config.keys);

/** The client's settings as honk starts with `config`. Throws a ConfigError for wrong "keys". */
export function startClientSettings(config: LoadedConfig, env: Env): ClientSettings {
  const inUse = settingsOf(config);
  return { live: liveSettings(inUse, env), keys: keysOf(config), inUse };
}

/**
 * `now` with the settings in `changed` taken from `values`. `warnings` say what it could
 * not use, such as an unknown "timestamps" format.
 *
 *   reloadLiveSettings(now, { joinPart: "smart" }, ["joinPart"], env)
 *     -> { next: { ...now, display: { ...now.display, joinPart: "smart" } }, warnings: [] }
 */
export function reloadLiveSettings(
  now: LiveSettings,
  values: SettingValues,
  changed: readonly SettingKey[],
  env: Env,
): { next: LiveSettings; warnings: string[] } {
  const read = liveSettings(values, env);
  const next: Record<string, unknown> = { ...now };
  for (const key of changed) {
    const field = LIVE_FIELD[key];
    if (field) next[field] = read[field];
  }
  const warning = changed.includes("timestamps") ? selectTimeFormat(values.timestamps).warning : undefined;
  return { next: next as unknown as LiveSettings, warnings: warning ? [warning] : [] };
}

/**
 * `now` with the settings honk read, `values`, put in use: the client's at once, the
 * "start" ones not before the next start. `changed` is every one of them that differs.
 * Those whose scope is "core" are left to the Core.
 */
function takeValues(now: ClientSettings, values: SettingValues, env: Env): { next: ClientSettings; changed: SettingKey[]; warnings: string[] } {
  const changed = changedSettings(now.inUse, values).filter((key) => SETTINGS[key].scope !== "core");
  const { next: live, warnings } = reloadLiveSettings(now.live, values, changed, env);
  const waiting = Object.fromEntries(scoped(changed, "start").map((key) => [key, now.inUse[key]]));
  return { next: { ...now, live, inUse: { ...values, ...waiting } }, changed, warnings };
}

/**
 * The client's part of /reload, from the config file as /reload reads it. `report` is
 * for manager.reloadConfig, which says what changed. Throws a ConfigError for wrong "keys":
 *
 *   reloadClientSettings(now, config with "theme": "nord" and "title": false, env).report
 *     -> { applied: ["theme"], later: ["title"], notes: [] }
 */
export function reloadClientSettings(
  now: ClientSettings,
  reloaded: LoadedConfig,
  env: Env,
): { next: ClientSettings; report: ClientReload; warnings: string[] } {
  const { next, changed, warnings } = takeValues(now, settingsOf(reloaded), env);
  const keys = keysOf(reloaded);
  const notes = Bun.deepEquals(now.keys, keys) ? [] : ["changed the keys"];
  return { next: { ...next, keys }, report: { applied: scoped(changed, "client"), later: scoped(changed, "start"), notes }, warnings };
}

/** The manager, as the client's settings use it. See IrcManager for each. */
export interface CoreSettings {
  saveCoreSetting<K extends SettingKey>(key: K, value: SettingValues[K] | undefined): string | undefined;
  coreSettings(): Partial<SettingValues>;
  reloadConfig(client: ClientReload): ReloadResult;
}

/** Where the client's settings live and go. */
export interface SettingsIo {
  /** The config file honk read, or the one it creates. */
  configPath: string;
  /** honk's command line: its flags win over the file, as at the start. */
  startArgs: readonly string[];
  env: Env;
  core: CoreSettings;
  /** The client's settings now. */
  now(): ClientSettings;
  /** Puts `next` in use, and shows `warnings`. */
  use(next: ClientSettings, warnings: string[]): void;
}

/**
 * Saves `value` for `key` in the config file (undefined takes the key out, back to its
 * default), and applies it. The Client writes its own settings. One whose scope is
 * "core" is the Core's to write and apply. Only the settings are read, so a server entry
 * honk can't use does not stop a save. Returns why it could not, and then the file is
 * unchanged:
 *
 *   saveSetting("nickColumnMax", 40, io)
 *     -> 'config.json: "nickColumnMax" must be a whole number from 8 to 32, not 40'
 */
function saveSetting<K extends SettingKey>(key: K, value: SettingValues[K] | undefined, io: SettingsIo): string | undefined {
  if (SETTINGS[key].scope === "core") return io.core.saveCoreSetting(key, value);
  let values: SettingValues;
  try {
    saveSettingInFile(io.configPath, key, value);
    values = { ...readSettingsFile(io.configPath), ...flagValues(io.startArgs) };
  } catch (err) {
    if (!isFileProblem(err)) throw err;
    return (err as Error).message;
  }
  const { next, warnings } = takeValues(io.now(), values, io.env);
  io.use(next, warnings);
  return undefined;
}

/**
 * /reload: the Client reads the file for its part, the Core reloads its own and says
 * one line for both. The Client's part applies only when the Core could read the file
 * too, so a file honk can't use changes nothing on either side.
 */
function reload(io: SettingsIo): Line[] {
  let read: ReturnType<typeof reloadClientSettings>;
  try {
    read = reloadClientSettings(io.now(), readReloadable(io.configPath, io.startArgs), io.env);
  } catch (err) {
    if (!isFileProblem(err)) throw err;
    return [{ text: nothingChanged(err), kind: "error" }];
  }
  const done = io.core.reloadConfig(read.report);
  if (done.ok) io.use(read.next, read.warnings);
  return done.lines;
}

/** What App needs of the settings: the settings screen, and /reload. */
export interface SettingsAccess {
  /** The settings the config file holds now: a key left out is undefined. Throws a ConfigError. */
  settingsInFile(): SettingValues;
  /** The settings in use now, the Core's too: a "start" one keeps the value honk started with. */
  settingsInUse(): SettingValues;
  /** Saves a setting in the config file and applies it. Returns why it could not. */
  saveSetting<K extends SettingKey>(key: K, value: SettingValues[K] | undefined): string | undefined;
  /** The config file, as the screen names it, such as "~/.config/honk/config.json". */
  configFileShown(): string;
  /** The settings a command-line flag sets for this run, such as "theme" for --theme. */
  flaggedSettings(): SettingKey[];
  /** /reload: the Client's settings, then the Core's. Returns the lines to show. */
  reload(): Line[];
}

export function settingsAccess(io: SettingsIo): SettingsAccess {
  return {
    settingsInFile: () => readSettingsFile(io.configPath),
    settingsInUse: () => ({ ...io.now().inUse, ...io.core.coreSettings() }),
    saveSetting: (key, value) => saveSetting(key, value, io),
    configFileShown: () => shownPath(io.configPath),
    flaggedSettings: () => flaggedSettings(io.startArgs),
    reload: () => reload(io),
  };
}

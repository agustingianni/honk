// The settings the Client (the TUI) owns: it applies those whose scope is "client",
// keeps the "keys" of the config, and knows each setting's value in use. It also saves
// a setting from the settings screen and the theme picker, and hands those whose scope
// is "core" to the manager (see docs/adr/0008-a-core-and-clients.md):
//
//   "joinPart": "smart" in the file, then /reload -> the channel hides old joins at once
//   save("ctcpTime", "local")                     -> the file, then manager.applyCoreSettings

import { flaggedSettings, flagValues, type LoadedConfig, readReloadable, settingsOf } from "./config.ts";
import { ConfigError } from "./configValues.ts";
import type { ClientReload } from "./irc/manager.ts";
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
  ascii: boolean;
  linkCommand: string[] | false | undefined;
  mouse: boolean;
  bell: boolean;
  /** The "theme" of the config, as written: the client finds it among its themes. */
  theme: string | undefined;
}

/**
 * The settings as the Client holds them. index.tsx keeps them in HotState, so they
 * outlive a hot reload.
 */
export interface ClientSettings {
  live: LiveSettings;
  /** The "keys" of the config, as last read. */
  keys: KeyOverrides;
  /**
   * Every setting, as honk uses it now. One whose scope is "start" keeps the value honk
   * started with. The settings screen shows them.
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
    ascii: wantsAscii(values.ascii, env),
    linkCommand: values.linkCommand,
    mouse: inEffect.mouse,
    bell: inEffect.bell,
    theme: values.theme,
  };
}

/** The client's settings as honk starts with `config`. */
export function startClientSettings(config: LoadedConfig, env: Env): ClientSettings {
  const inUse = settingsOf(config);
  return { live: liveSettings(inUse, env), keys: config.keys ?? {}, inUse };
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
 * "start" ones not before the next start. `changed` is every setting that differs.
 */
function takeValues(now: ClientSettings, values: SettingValues, env: Env): { next: ClientSettings; changed: SettingKey[]; warnings: string[] } {
  const changed = changedSettings(now.inUse, values);
  const { next: live, warnings } = reloadLiveSettings(now.live, values, changed, env);
  const waiting = Object.fromEntries(scoped(changed, "start").map((key) => [key, now.inUse[key]]));
  return { next: { ...now, live, inUse: { ...values, ...waiting } }, changed, warnings };
}

/**
 * The client's part of /reload, from the config file as /reload reads it. `report` is
 * for manager.reloadConfig, which says what changed:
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
  const keys = reloaded.keys ?? {};
  const notes = Bun.deepEquals(now.keys, keys) ? [] : ["changed the keys"];
  return { next: { ...next, keys }, report: { applied: scoped(changed, "client"), later: scoped(changed, "start"), notes }, warnings };
}

/** The manager, as the client's settings use it. */
export interface CoreSettings {
  applyCoreSettings(values: SettingValues): unknown;
  reloadConfig(client: ClientReload): Line[];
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
 * Writes `value` for `key` in the config file (undefined takes the key out), then
 * applies the file's settings: the client's here, the Core's in `core`. Only the
 * settings are read, so a server entry honk can't use does not stop a save. Returns why
 * it could not, and then the file is unchanged:
 *
 *   saveClientSetting("nickColumnMax", 40, io)
 *     -> 'config.json: "nickColumnMax" must be a whole number from 8 to 32, not 40'
 */
export function saveClientSetting<K extends SettingKey>(key: K, value: SettingValues[K] | undefined, io: SettingsIo): string | undefined {
  let values: SettingValues;
  try {
    saveSettingInFile(io.configPath, key, value);
    values = { ...readSettingsFile(io.configPath), ...flagValues(io.startArgs) };
  } catch (err) {
    if (!(err instanceof ConfigError) && !(err as NodeJS.ErrnoException).code) throw err;
    return (err as Error).message;
  }
  const { next, changed, warnings } = takeValues(io.now(), values, io.env);
  io.use(next, warnings);
  if (scoped(changed, "core").length > 0) io.core.applyCoreSettings(values);
  return undefined;
}

/**
 * /reload: the client's part first, so the screen shows the new settings, then the
 * Core's, which says one line for both. A file honk can't read changes nothing, and
 * the Core says why.
 */
export function reloadSettings(io: SettingsIo): Line[] {
  let reloaded: LoadedConfig;
  try {
    reloaded = readReloadable(io.configPath, io.startArgs);
  } catch (err) {
    if (!(err instanceof ConfigError) && !(err as NodeJS.ErrnoException).code) throw err;
    return io.core.reloadConfig({ applied: [], later: [], notes: [] });
  }
  const { next, report, warnings } = reloadClientSettings(io.now(), reloaded, io.env);
  io.use(next, warnings);
  return io.core.reloadConfig(report);
}

/** What App needs of the settings: the settings screen, and /reload. */
export interface SettingsAccess {
  /** The settings the config file holds now: a key left out is undefined. Throws a ConfigError. */
  settingsInFile(): SettingValues;
  /** The settings in use now: a "start" one keeps the value honk started with. */
  settingsInUse(): SettingValues;
  /** See saveClientSetting. */
  saveSetting<K extends SettingKey>(key: K, value: SettingValues[K] | undefined): string | undefined;
  /** The config file, as the screen names it, such as "~/.config/honk/config.json". */
  configFileShown(): string;
  /** The settings a command-line flag sets for this run, such as "theme" for --theme. */
  flaggedSettings(): SettingKey[];
  /** See reloadSettings. */
  reload(): Line[];
}

export function settingsAccess(io: SettingsIo): SettingsAccess {
  return {
    settingsInFile: () => readSettingsFile(io.configPath),
    settingsInUse: () => io.now().inUse,
    saveSetting: (key, value) => saveClientSetting(key, value, io),
    configFileShown: () => shownPath(io.configPath),
    flaggedSettings: () => flaggedSettings(io.startArgs),
    reload: () => reloadSettings(io),
  };
}

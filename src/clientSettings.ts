// The settings the client (the TUI) applies itself: those whose SETTING_SCOPE is
// "client". /reload changes them while honk runs:
//
//   "joinPart": "smart" in the file, then /reload -> the channel hides old joins at once

import type { LoadedConfig } from "./config.ts";
import { DISPLAY_KEYS, SETTINGS, type SettingKey } from "./settings.ts";
import type { AppDisplay } from "./types.ts";
import { wantsAscii } from "./ui/glyphs.ts";
import { selectTimeFormat, type TimeFormat } from "./ui/timeFormat.ts";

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

/** The settings of `config`, as the client uses them. `env` decides "ascii" when the config leaves it out. */
export function liveSettings(config: LoadedConfig, env: Record<string, string | undefined>): LiveSettings {
  return {
    display: config.display,
    timeFormat: selectTimeFormat(config.timestamps).format,
    ascii: wantsAscii(config.ascii, env),
    linkCommand: config.linkCommand,
    mouse: config.mouse ?? SETTINGS.mouse.default,
    bell: config.bell ?? SETTINGS.bell.default,
    theme: config.theme,
  };
}

/**
 * The client's part of /reload: `now` with the settings in `changed` taken from
 * `reloaded`. `warnings` say what it could not use, such as an unknown "timestamps"
 * format.
 *
 *   reloadLiveSettings(now, config with "joinPart": "smart", ["joinPart"], env)
 *     -> { next: { ...now, display: { ...now.display, joinPart: "smart" } }, warnings: [] }
 */
export function reloadLiveSettings(
  now: LiveSettings,
  reloaded: LoadedConfig,
  changed: readonly SettingKey[],
  env: Record<string, string | undefined>,
): { next: LiveSettings; warnings: string[] } {
  const read = liveSettings(reloaded, env);
  const next: Record<string, unknown> = { ...now };
  for (const key of changed) {
    const field = LIVE_FIELD[key];
    if (field) next[field] = read[field];
  }
  const warning = changed.includes("timestamps") ? selectTimeFormat(reloaded.timestamps).warning : undefined;
  return { next: next as unknown as LiveSettings, warnings: warning ? [warning] : [] };
}

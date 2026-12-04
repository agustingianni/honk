// The settings the client (the TUI) applies itself, and which of them /reload can change
// while honk runs. The Core applies its own first (IrcManager.applySetting); the rest
// come here. A changed setting this file does not name waits for the next start, and
// /reload says so:
//
//   "title" changes when honk starts again.

import type { LoadedConfig } from "./config.ts";
import { DISPLAY_KEYS, SETTINGS, type SettingKey } from "./settings.ts";
import type { AppDisplay } from "./types.ts";
import { wantsAscii } from "./ui/glyphs.ts";
import { selectTimeFormat, type TimeFormat } from "./ui/timeFormat.ts";

/** The client's settings that can change while honk runs. */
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

const DISPLAY: ReadonlySet<SettingKey> = new Set(DISPLAY_KEYS);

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
 * The client's part of /reload: the settings in `changed` it applies, from `reloaded`,
 * and the ones that wait for the next start (`later`). `warnings` say what it could not
 * use, such as an unknown "timestamps" format.
 *
 *   reloadLiveSettings(now, config with "joinPart": "smart" and "title": false, ["joinPart", "title"], env)
 *     -> { next: { ...now, display: { ...now.display, joinPart: "smart" } }, later: ["title"], warnings: [] }
 */
export function reloadLiveSettings(
  now: LiveSettings,
  reloaded: LoadedConfig,
  changed: readonly SettingKey[],
  env: Record<string, string | undefined>,
): { next: LiveSettings; later: SettingKey[]; warnings: string[] } {
  const read = liveSettings(reloaded, env);
  const next = { ...now };
  const later: SettingKey[] = [];
  const warnings: string[] = [];
  for (const key of changed) {
    if (DISPLAY.has(key)) next.display = read.display;
    else if (key === "timestamps") {
      next.timeFormat = read.timeFormat;
      const { warning } = selectTimeFormat(reloaded.timestamps);
      if (warning) warnings.push(warning);
    } else if (key === "ascii") next.ascii = read.ascii;
    else if (key === "linkCommand") next.linkCommand = read.linkCommand;
    else if (key === "mouse") next.mouse = read.mouse;
    else if (key === "bell") next.bell = read.bell;
    else if (key === "theme") next.theme = read.theme;
    else later.push(key);
  }
  return { next, later, warnings };
}

import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { LIVE_FIELD, liveSettings, reloadLiveSettings } from "./clientSettings.ts";
import { SETTINGS } from "./settings.ts";
import { loadConfig, settingsOf } from "./config.ts";
import { tempDir } from "./testTempDir.ts";

/** The settings honk loads from a file that holds `config`. */
function load(config: object) {
  const path = join(tempDir("client-settings"), "config.json");
  writeFileSync(path, JSON.stringify(config));
  return settingsOf(loadConfig(["--config", path]));
}

const env = { TERM: "xterm-256color" };
/** The settings of a config that sets none. */
const defaults = () => liveSettings(load({}), env);

test("the defaults, with ascii from TERM", () => {
  const before = defaults();
  expect(before).toEqual({
    display: before.display,
    timeFormat: "HH:mm",
    hideTimeBelow: 60,
    ascii: false,
    linkCommand: undefined,
    mouse: true,
    bell: false,
    theme: undefined,
  });
  expect(liveSettings(load({}), { TERM: "linux" }).ascii).toBe(true);
});

test("each setting it knows changes, and only the changed ones", () => {
  const before = defaults();
  const config = load({ timestamps: "HH:mm:ss", hideTimeBelow: 0, ascii: true, linkCommand: false, mouse: false, bell: true, nickColumnMax: 20 });
  const { next, warnings } = reloadLiveSettings(before, config, ["timestamps", "hideTimeBelow", "ascii", "linkCommand", "mouse", "bell", "nickColumnMax"], env);
  expect(next).toEqual({
    display: { ...before.display, nickColumnMax: 20 },
    timeFormat: "HH:mm:ss",
    hideTimeBelow: 0,
    ascii: true,
    linkCommand: false,
    mouse: false,
    bell: true,
    theme: undefined,
  });
  expect(warnings).toEqual([]);
  // Not in `changed`: kept as it was.
  expect(reloadLiveSettings(before, config, [], env).next).toEqual(before);
});

test("an unknown time format warns, and keeps the one in use", () => {
  const before = defaults();
  const { next, warnings } = reloadLiveSettings(before, load({ timestamps: "HH" }), ["timestamps"], env);
  expect(next.timeFormat).toBe("HH:mm");
  expect(warnings).toEqual([expect.stringContaining('unknown timestamps format "HH"')]);
});

test("it changes each setting whose scope is \"client\", and only those", () => {
  const client = Object.entries(SETTINGS).filter(([, setting]) => setting.scope === "client").map(([key]) => key);
  expect(Object.keys(LIVE_FIELD).sort()).toEqual(client.sort());
});

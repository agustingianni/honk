import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { liveSettings, reloadLiveSettings } from "./clientSettings.ts";
import { loadConfig } from "./config.ts";
import { tempDir } from "./testTempDir.ts";

/** The config honk loads from a file that holds `config`. */
function load(config: object) {
  const path = join(tempDir("client-settings"), "config.json");
  writeFileSync(path, JSON.stringify(config));
  return loadConfig(["--config", path]);
}

const env = { TERM: "xterm-256color" };
/** The settings of a config that sets none. */
const defaults = () => liveSettings(load({}), env);

test("the defaults, with ascii from TERM", () => {
  const before = defaults();
  expect(before).toEqual({
    display: before.display,
    timeFormat: "HH:mm",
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
  const config = load({ timestamps: "HH:mm:ss", ascii: true, linkCommand: false, mouse: false, bell: true, nickColumnMax: 20 });
  const { next, later, warnings } = reloadLiveSettings(before, config, ["timestamps", "ascii", "linkCommand", "mouse", "bell", "nickColumnMax"], env);
  expect(next).toEqual({
    display: { ...before.display, nickColumnMax: 20 },
    timeFormat: "HH:mm:ss",
    ascii: true,
    linkCommand: false,
    mouse: false,
    bell: true,
    theme: undefined,
  });
  expect([later, warnings]).toEqual([[], []]);
  // Not in `changed`: kept as it was.
  expect(reloadLiveSettings(before, config, [], env).next).toEqual(before);
});

test("a setting it can't change now waits, and an unknown time format warns", () => {
  const before = defaults();
  const config = load({ theme: "nord", notifications: false, title: false, timestamps: "HH" });
  const { next, later, warnings } = reloadLiveSettings(before, config, ["theme", "notifications", "title", "timestamps"], env);
  expect(later).toEqual(["notifications", "title"]);
  expect([next.theme, next.timeFormat]).toEqual(["nord", "HH:mm"]);
  expect(warnings).toEqual([expect.stringContaining('unknown timestamps format "HH"')]);
});

/**
 * /reload and the settings of the config file: the Core applies its own at once, the
 * client its own, and /reload names the ones that wait for the next start.
 */
import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { liveSettings, reloadLiveSettings } from "../clientSettings.ts";
import { loadConfig, readConfigServers } from "../config.ts";
import { tempDir } from "../testTempDir.ts";
import { IrcManager, type OnReload } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";

let irc: FakeIrcd | undefined;
let m: IrcManager | undefined;

afterEach(async () => {
  m?.disconnectAll();
  await irc?.stop();
  irc = undefined;
  m = undefined;
});

/** A config file holding `config`, and a manager that reads it, with `onReload` as the client. */
function start(config: object, onReload?: OnReload): { path: string; write: (config: object) => void; reload: () => string[] } {
  const path = join(tempDir("reload-settings"), "config.json");
  const write = (c: object) => writeFileSync(path, JSON.stringify(c));
  write(config);
  m = new IrcManager({ configPath: path, ...(onReload ? { onReload } : {}) });
  return { path, write, reload: () => m!.reloadConfig().map((l) => l.text) };
}

test("a new top-level highlight is a Mention at once", async () => {
  irc = await FakeIrcd.start({ network: "alpha" });
  const server = { id: "alpha", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#honk"] };
  const { path, write, reload } = start({ servers: [server] });
  for (const s of readConfigServers(path)) m!.addServer(s);
  await until(() => Boolean(m!.getSnapshot().servers[0]?.buffers["#honk"]));
  m!.setActive("alpha", STATUS_BUFFER);

  write({ servers: [server], highlights: ["deploy"] });
  expect(reload()).toEqual([`Reloaded ${path}: changed "highlights".`]);
  irc.say("alice", "#honk", "deploy done");
  const line = () => m!.getSnapshot().servers[0]!.buffers["#honk"]!.messages.find((x) => x.text === "deploy done");
  await until(() => Boolean(line()));
  expect(line()!.isMention).toBe(true);
});

test("a setting no one can change while honk runs is named, at each /reload until the next start", () => {
  const { path, write, reload } = start({ servers: [] });
  write({ servers: [], title: false, sendTyping: true });
  expect(reload()).toEqual([`Reloaded ${path}: changed "sendTyping".`, `"title" changes when honk starts again.`]);
  expect(reload()).toEqual([`"title" changes when honk starts again.`]);
  // Back as it was at the start: nothing waits any more.
  write({ servers: [], sendTyping: true });
  expect(reload()).toEqual([`Nothing changed in ${path}.`]);
});

test("the client applies the display settings and the theme, and leaves the title for the next start", () => {
  let now = liveSettings(loadConfig(["--config", join(tempDir("reload-settings"), "none.json")]), {});
  const { path, write, reload } = start({ servers: [] }, (config, changed) => {
    now = reloadLiveSettings(now, config, changed, {}).next;
    return [];
  });
  write({ servers: [], theme: "nord", joinPart: "smart", density: "compact", title: false });
  expect(reload()).toEqual([`Reloaded ${path}: changed "theme", "joinPart" and "density".`, `"title" changes when honk starts again.`]);
  expect([now.theme, now.display.joinPart, now.display.density]).toEqual(["nord", "smart", "compact"]);
});

test("a setting saved from honk applies at once, and /reload then finds no change", () => {
  const changes: string[][] = [];
  const { path, reload } = start({ servers: [] }, (_config, changed) => {
    changes.push(changed);
    return [];
  });
  expect(m!.saveSetting("theme", "nord")).toBeUndefined();
  expect(m!.saveSetting("highlights", ["deploy"])).toBeUndefined();
  expect(changes).toEqual([["theme"], []]);
  expect(m!.settingsInUse()).toMatchObject({ theme: "nord", highlights: ["deploy"] });
  expect(reload()).toEqual([`Nothing changed in ${path}.`]);
  // Back to the default: the key leaves the file.
  expect(m!.saveSetting("theme", undefined)).toBeUndefined();
  expect(JSON.parse(readFileSync(path, "utf-8"))).toEqual({ servers: [], highlights: ["deploy"] });
});

test("a value the setting refuses is not saved, and says why", () => {
  const { path } = start({ servers: [] });
  expect(m!.saveSetting("nickColumnMax", 40)).toBe(`${path}: "nickColumnMax" must be a whole number from 8 to 32, not 40`);
  expect(m!.settingsInUse().nickColumnMax).toBeUndefined();
});

test("a setting that waits for the next start is saved, and keeps its old value in use", () => {
  start({ servers: [] });
  expect(m!.saveSetting("title", false)).toBeUndefined();
  expect(m!.settingsInUse().title).toBeUndefined();
});

test("a key set to its default, or left out, is no change", () => {
  const { path, write, reload } = start({ servers: [] });
  write({ servers: [], joinPart: "all", bell: false, highlights: [] });
  expect(reload()).toEqual([`Nothing changed in ${path}.`]);
});

test("a save checks the whole file first: with a part honk can't use, nothing is written", () => {
  const { path, write } = start({ servers: [] });
  write({ servers: [], keys: { nope: ["x"] } });
  const before = readFileSync(path, "utf-8");
  expect(m!.saveSetting("bell", true)).toContain(path);
  expect(readFileSync(path, "utf-8")).toBe(before);
});

test("taking a key out when there is no file writes nothing and is no error", () => {
  m = new IrcManager({ configPath: join(tempDir("reload-settings"), "none.json") });
  expect(m.saveSetting("bell", undefined)).toBeUndefined();
});

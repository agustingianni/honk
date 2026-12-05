/**
 * /reload and the settings of the config file: the Core applies its own at once, the
 * client its own, and /reload names the ones that wait for the next start.
 */
import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { type ClientSettings, settingsAccess, startClientSettings } from "../clientSettings.ts";
import { loadConfig, readConfigServers } from "../config.ts";
import { tempDir } from "../testTempDir.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";

let irc: FakeIrcd | undefined;
let m: IrcManager | undefined;

afterEach(async () => {
  m?.disconnectAll();
  await irc?.stop();
  irc = undefined;
  m = undefined;
});

/**
 * A config file holding `config`, a manager that reads it, and the client's settings,
 * kept here instead of in index.tsx's hot state. `uses` counts their puts in use.
 */
function start(config: object) {
  const path = join(tempDir("reload-settings"), "config.json");
  const write = (c: object) => writeFileSync(path, JSON.stringify(c));
  write(config);
  m = new IrcManager({ configPath: path });
  let now: ClientSettings = startClientSettings(loadConfig(["--config", path]), {});
  const client = { now: () => now, uses: 0, core: [] as unknown[] };
  const core = {
    applyCoreSettings: (values: Parameters<IrcManager["applyCoreSettings"]>[0]) => {
      client.core.push(values);
      return m!.applyCoreSettings(values);
    },
    reloadConfig: (report: Parameters<IrcManager["reloadConfig"]>[0]) => m!.reloadConfig(report),
  };
  const settings = settingsAccess({
    configPath: path,
    startArgs: [],
    env: {},
    core,
    now: () => now,
    use: (next) => {
      now = next;
      client.uses += 1;
    },
  });
  return { path, write, reload: () => settings.reload().map((l) => l.text), settings, client };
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
  const { path, write, reload, client } = start({ servers: [] });
  write({ servers: [], theme: "nord", joinPart: "smart", density: "compact", title: false });
  expect(reload()).toEqual([`Reloaded ${path}: changed "theme", "density" and "joinPart".`, `"title" changes when honk starts again.`]);
  const { live, inUse } = client.now();
  expect([live.theme, live.display.joinPart, live.display.density]).toEqual(["nord", "smart", "compact"]);
  expect(inUse.title).toBeUndefined();
});

test("one /reload says the Core's and the client's settings in one line, in the order of SETTINGS", () => {
  const { path, write, reload } = start({ servers: [] });
  write({ servers: [], ctcpTime: "local", theme: "nord", highlights: ["deploy"] });
  expect(reload()).toEqual([`Reloaded ${path}: changed "theme", "highlights" and "ctcpTime".`]);
});

test("a file honk can't use changes nothing, on either side", () => {
  const { write, reload, client } = start({ servers: [] });
  write({ servers: [], theme: "nord", keys: { nope: ["x"] } });
  expect(reload()).toEqual([expect.stringContaining("Nothing changed.")]);
  expect(client.uses).toBe(0);
  expect(client.now().live.theme).toBeUndefined();
});

test("a setting saved from honk applies at once, and /reload then finds no change", () => {
  const { path, reload, settings, client } = start({ servers: [] });
  expect(settings.saveSetting("theme", "nord")).toBeUndefined();
  // A client setting: the manager is not called.
  expect(client.core).toEqual([]);
  expect(client.now().live.theme).toBe("nord");
  expect(settings.saveSetting("highlights", ["deploy"])).toBeUndefined();
  expect(client.core).toEqual([{ theme: "nord", highlights: ["deploy"] }].map((v) => expect.objectContaining(v)));
  expect(settings.settingsInUse()).toMatchObject({ theme: "nord", highlights: ["deploy"] });
  expect(reload()).toEqual([`Nothing changed in ${path}.`]);
  // Back to the default: the key leaves the file.
  expect(settings.saveSetting("theme", undefined)).toBeUndefined();
  expect(JSON.parse(readFileSync(path, "utf-8"))).toEqual({ servers: [], highlights: ["deploy"] });
});

test("a value the setting refuses is not saved, and says why", () => {
  const { path, settings, client } = start({ servers: [] });
  const before = settings.settingsInUse();
  expect(settings.saveSetting("nickColumnMax", 40)).toBe(`${path}: "nickColumnMax" must be a whole number from 8 to 32, not 40`);
  expect(settings.settingsInUse()).toEqual(before);
  expect(client.uses).toBe(0);
});

test("a setting that waits for the next start is saved, and keeps its old value in use", () => {
  const { path, settings } = start({ servers: [] });
  expect(settings.saveSetting("title", false)).toBeUndefined();
  expect(settings.settingsInUse().title).toBeUndefined();
  expect(JSON.parse(readFileSync(path, "utf-8")).title).toBe(false);
});

test("a key set to its default, or left out, is no change", () => {
  const { path, write, reload } = start({ servers: [] });
  write({ servers: [], joinPart: "all", bell: false, highlights: [] });
  expect(reload()).toEqual([`Nothing changed in ${path}.`]);
});

test("a save reads only the settings: a part of the file honk can't use does not stop it", () => {
  const { path, write, settings, client } = start({ servers: [] });
  write({ servers: [{ host: "" }], keys: { nope: ["x"] } });
  expect(settings.saveSetting("bell", true)).toBeUndefined();
  expect(JSON.parse(readFileSync(path, "utf-8")).bell).toBe(true);
  expect(client.now().live.bell).toBe(true);
});

test("a flag on the command line still wins over a saved value", () => {
  const path = join(tempDir("reload-settings"), "config.json");
  writeFileSync(path, "{}");
  m = new IrcManager({ configPath: path });
  let now = startClientSettings(loadConfig(["--config", path, "--theme", "dusk"]), {});
  const settings = settingsAccess({ configPath: path, startArgs: ["--theme", "dusk"], env: {}, core: m, now: () => now, use: (next) => void (now = next) });
  expect(settings.saveSetting("theme", "nord")).toBeUndefined();
  expect(JSON.parse(readFileSync(path, "utf-8")).theme).toBe("nord");
  expect(now.live.theme).toBe("dusk");
  expect(settings.flaggedSettings()).toEqual(["theme"]);
});

test("taking a key out when there is no file writes nothing and is no error", () => {
  const path = join(tempDir("reload-settings"), "none.json");
  m = new IrcManager({ configPath: path });
  let now = startClientSettings(loadConfig(["--config", path]), {});
  const settings = settingsAccess({ configPath: path, startArgs: [], env: {}, core: m, now: () => now, use: (next) => void (now = next) });
  expect(settings.saveSetting("bell", undefined)).toBeUndefined();
});

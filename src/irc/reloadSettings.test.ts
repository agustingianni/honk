/**
 * /reload and the settings of the config file: the Core applies its own at once, the
 * client its own, and /reload names the ones that wait for the next start.
 */
import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { readConfigServers } from "../config.ts";
import { testSettings } from "../testApp.tsx";
import { tempDir } from "../testTempDir.ts";
import { type ClientReload, IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { findBuffer } from "./buffers.ts";

let irc: FakeIrcd | undefined;
let m: IrcManager | undefined;

afterEach(async () => {
  m?.disconnectAll();
  await irc?.stop();
  irc = undefined;
  m = undefined;
});

/**
 * A config file holding `config`, a manager that reads it, and the client's settings, as
 * index.tsx keeps them. `client.uses` counts their puts in use, and `client.coreSaves`
 * the saves the Client hands to the Core.
 */
function start(config: object, startArgs: string[] = []) {
  const path = join(tempDir("reload-settings"), "config.json");
  const write = (c: object) => writeFileSync(path, JSON.stringify(c));
  write(config);
  const manager = new IrcManager({ configPath: path, startArgs });
  m = manager;
  const client = { uses: 0, coreSaves: [] as string[] };
  const core = {
    saveCoreSetting: ((key, value) => {
      client.coreSaves.push(key);
      return manager.saveCoreSetting(key, value);
    }) as IrcManager["saveCoreSetting"],
    coreSettings: () => manager.coreSettings(),
    reloadConfig: (report: ClientReload) => manager.reloadConfig(report),
  };
  const settings = testSettings(manager, path, { startArgs, core, onUse: () => void (client.uses += 1) });
  return { path, write, reload: () => settings.reload().map((l) => l.text), settings, client };
}

test("a new top-level highlight is a Mention at once", async () => {
  irc = await FakeIrcd.start({ network: "alpha" });
  const server = { id: "alpha", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: { "#honk": {} } };
  const { path, write, reload } = start({ servers: [server] });
  for (const s of readConfigServers(path)) m!.addServer(s);
  await until(() => Boolean(findBuffer(m!.getSnapshot().servers[0], "#honk")));
  m!.setActive("alpha", STATUS_BUFFER);

  write({ servers: [server], highlights: ["deploy"] });
  expect(reload()).toEqual([`Reloaded ${path}: changed "highlights".`]);
  irc.say("alice", "#honk", "deploy done");
  const line = () => findBuffer(m!.getSnapshot().servers[0]!, "#honk")!.messages.find((x) => x.text === "deploy done");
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
  const { path, write, reload, settings } = start({ servers: [] });
  write({ servers: [], theme: "nord", joinPart: "smart", density: "compact", title: false });
  expect(reload()).toEqual([`Reloaded ${path}: changed "theme", "density" and "joinPart".`, `"title" changes when honk starts again.`]);
  const { live, inUse } = settings.now();
  expect([live.theme, live.display.joinPart, live.display.density]).toEqual(["nord", "smart", "compact"]);
  expect(inUse.title).toBeUndefined();
});

test("one /reload says the Core's and the client's settings in one line, in the order of SETTINGS", () => {
  const { path, write, reload } = start({ servers: [] });
  write({ servers: [], ctcpTime: "local", theme: "nord", highlights: ["deploy"] });
  expect(reload()).toEqual([`Reloaded ${path}: changed "theme", "highlights" and "ctcpTime".`]);
});

test("a file honk can't use changes nothing, on either side", () => {
  const { write, reload, client, settings } = start({ servers: [] });
  write({ servers: [], theme: "nord", keys: { nope: ["x"] } });
  expect(reload()).toEqual([expect.stringContaining("Nothing changed.")]);
  expect(client.uses).toBe(0);
  expect(settings.now().live.theme).toBeUndefined();
});

test("a setting saved from honk applies at once, and /reload then finds no change", () => {
  const { path, reload, settings, client } = start({ servers: [] });
  expect(settings.saveSetting("theme", "nord")).toBeUndefined();
  expect(settings.now().live.theme).toBe("nord");
  expect(settings.saveSetting("highlights", ["deploy"])).toBeUndefined();
  // Each side saves its own: "highlights" is the Core's.
  expect(client.coreSaves).toEqual(["highlights"]);
  expect(m!.coreSettings().highlights).toEqual(["deploy"]);
  expect(settings.settingsInUse()).toMatchObject({ theme: "nord", highlights: ["deploy"] });
  expect(reload()).toEqual([`Nothing changed in ${path}.`]);
  // Back to the default: the key leaves the file.
  expect(settings.saveSetting("theme", undefined)).toBeUndefined();
  expect(JSON.parse(readFileSync(path, "utf-8"))).toEqual({ servers: [], highlights: ["deploy"] });
});

test("the Core saves only its own settings", () => {
  start({ servers: [] });
  expect(m!.saveCoreSetting("joinPart", "smart")).toBe(`"joinPart" is the Client's to save`);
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
  const { path, write, settings } = start({ servers: [] });
  write({ servers: [{ host: "" }], keys: { nope: ["x"] } });
  expect(settings.saveSetting("bell", true)).toBeUndefined();
  expect(settings.saveSetting("ctcpTime", "local")).toBeUndefined();
  expect(JSON.parse(readFileSync(path, "utf-8"))).toMatchObject({ bell: true, ctcpTime: "local" });
  expect(settings.now().live.bell).toBe(true);
  expect(m!.coreSettings().ctcpTime).toBe("local");
});

test("a flag on the command line still wins over a saved value", () => {
  const { path, settings } = start({}, ["--theme", "dusk"]);
  expect(settings.saveSetting("theme", "nord")).toBeUndefined();
  expect(JSON.parse(readFileSync(path, "utf-8")).theme).toBe("nord");
  expect(settings.now().live.theme).toBe("dusk");
  expect(settings.flaggedSettings()).toEqual(["theme"]);
});

test("taking a key out when there is no file writes nothing and is no error", () => {
  const path = join(tempDir("reload-settings"), "none.json");
  m = new IrcManager({ configPath: path });
  const settings = testSettings(m, path);
  expect(settings.saveSetting("bell", undefined)).toBeUndefined();
  expect(settings.saveSetting("ctcpTime", undefined)).toBeUndefined();
});

/**
 * /reload and the settings of the config file: the Core applies its own at once, the
 * client its own, and /reload names the ones that wait for the next start.
 */
import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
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
    const done = reloadLiveSettings(now, config, changed, {});
    now = done.next;
    return { notes: [], later: done.later };
  });
  write({ servers: [], theme: "nord", joinPart: "smart", density: "compact", title: false });
  expect(reload()).toEqual([`Reloaded ${path}: changed "theme", "joinPart" and "density".`, `"title" changes when honk starts again.`]);
  expect([now.theme, now.display.joinPart, now.display.density]).toEqual(["nord", "smart", "compact"]);
});

test("a theme the picker saved is no change", () => {
  const { path, write, reload } = start({ servers: [] });
  write({ servers: [], theme: "nord" });
  m!.settingSaved("theme", "nord");
  expect(reload()).toEqual([`Nothing changed in ${path}.`]);
});

test("a key set to its default, or left out, is no change", () => {
  const { path, write, reload } = start({ servers: [] });
  write({ servers: [], joinPart: "all", bell: false, highlights: [] });
  expect(reload()).toEqual([`Nothing changed in ${path}.`]);
});

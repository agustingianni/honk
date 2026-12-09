import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { readConfigServers } from "../config.ts";
import { findBuffer } from "./buffers.ts";
import { IrcManager } from "./manager.ts";
import { reloadWith, testConfigPath } from "./testReload.ts";

// A channel's key in the config file: "channels": {"#locked": {"key": "sekrit"}}.

let irc: FakeIrcd;
let m: IrcManager;
let configPath: string;
const ID = "lab";
const server = (id = ID) => m.getSnapshot().servers.find((s) => s.id === id);
const joined = (channel: string, id = ID) => (findBuffer(server(id), channel)?.users.length ?? 0) > 0;
const joins = () => irc.received.filter((l) => l.command === "JOIN").map((l) => l.raw);
const config = () => ({ id: ID, host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#honk"] });
/** The config with #locked and its key too. */
const locked = () => ({ ...config(), channels: ["#honk", "#locked"], channelKeys: { "#locked": "sekrit" } });

/** Loads `config()` and connects, until honk is in #honk. */
async function connectedWithHonk(): Promise<void> {
  reloadWith(m, configPath, [config()]);
  await m.connectServer(ID);
  await until(() => joined("#honk"));
}

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "Lab" });
  irc.setKey("#locked", "sekrit");
  configPath = testConfigPath();
  m = new IrcManager({ configPath });
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

test("a key in the config joins its channel", async () => {
  reloadWith(m, configPath, [locked()]);
  const [loaded] = readConfigServers(configPath);
  expect(loaded?.channelKeys).toEqual({ "#locked": "sekrit" });
  await m.connectServer(ID);
  await until(() => joined("#locked"));
  expect(joins()).toEqual(["JOIN #locked,#honk sekrit"]);
});

test("/reload with a new keyed channel joins it with its key, with no new connection", async () => {
  await connectedWithHonk();
  reloadWith(m, configPath, [locked()]);
  await until(() => joined("#locked"));
  expect(joins()).toEqual(["JOIN #honk", "JOIN #locked sekrit"]);
});

test("/save writes the channels as a map with their keys, and only you can read the file", async () => {
  const added = "127.0.0.1";
  m.handleInput(`/connect -notls 127.0.0.1 ${irc.port} #honk`);
  await until(() => joined("#honk", added));
  m.handleInput("/join #locked sekrit");
  await until(() => joined("#locked", added));
  m.runCommandOn(added, "/save");
  const text = readFileSync(configPath, "utf-8");
  expect(text).toContain('"channels": { "#honk": {}, "#locked": { "key": "sekrit" } }');
  if (process.platform !== "win32") expect(statSync(configPath).mode & 0o777).toBe(0o600);
  // A new honk started from the file joins #locked with its key.
  expect(readConfigServers(configPath)[0]?.channelKeys).toEqual({ "#locked": "sekrit" });
});

test("/reload that reconnects (a new login) still uses a key new in the file", async () => {
  await connectedWithHonk();
  const said = reloadWith(m, configPath, [{ ...locked(), realname: "new" }]);
  expect(said).toContain("reconnected");
  await until(() => joined("#locked"));
  expect(joins().at(-1)).toContain("sekrit");
});

test("a key taken out of the file is no longer used", async () => {
  reloadWith(m, configPath, [{ ...config(), autoConnect: false, channels: ["#locked"], channelKeys: { "#locked": "sekrit" } }]);
  reloadWith(m, configPath, [{ ...config(), autoConnect: false, channels: ["#locked"] }]);
  await m.connectServer(ID);
  await until(() => joins().length > 0);
  expect(joins()).toEqual(["JOIN #locked"]);
});

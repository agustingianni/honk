import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { emptyState, loadState, saveState, startServers } from "../state.ts";
import { IrcManager } from "./manager.ts";

/** The key of a channel on a remembered server is saved in state.json, so a restart joins it (docs/adr/0006). */

let irc: FakeIrcd;
let m: IrcManager;
const ID = "127.0.0.1";
const server = () => m.getSnapshot().servers.find((s) => s.id === ID);
const joined = (channel: string) => (server()?.buffers[channel]?.users.length ?? 0) > 0;
const joins = () => irc.received.filter((l) => l.command === "JOIN").map((l) => l.raw);

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "Wargames" });
  irc.setKey("#locked", "sekrit");
  m = new IrcManager();
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

/** Saves state.json as honk does at quit, and starts a new honk from it. */
async function restart(): Promise<void> {
  const path = join(mkdtempSync(join(tmpdir(), "honk-keys-")), "state.json");
  saveState(path, { ...emptyState(), servers: { cfg: m.rememberedServers() } });
  m.disconnectAll();
  m = new IrcManager();
  for (const s of startServers([], undefined, loadState(path).servers.cfg ?? [])) m.addServer(s.config, [], {}, s.added);
}

test("a key given to /join is saved, and the next start joins with it", async () => {
  m.handleInput(`/connect -notls 127.0.0.1 ${irc.port} #honk`);
  await until(() => joined("#honk"));
  m.handleInput("/join #locked sekrit");
  await until(() => joined("#locked"));
  expect(m.rememberedServers()[0]?.keys).toEqual({ "#locked": "sekrit" });
  await restart();
  await until(() => joined("#locked"));
  expect(joins().at(-1)).toBe("JOIN #locked,#honk sekrit");
});

test("a MODE +k while you are in it saves the new key; -k forgets it", async () => {
  m.handleInput(`/connect -notls 127.0.0.1 ${irc.port} #honk`);
  await until(() => joined("#honk"));
  irc.sendRaw(`:alice!a@h MODE #honk +k newkey`);
  await until(() => m.rememberedServers()[0]?.keys?.["#honk"] === "newkey");
  irc.sendRaw(`:alice!a@h MODE #honk -k`);
  await until(() => m.rememberedServers()[0]?.keys === undefined);
});

test("after /disconnect the key is still saved, and /connect joins with it", async () => {
  m.handleInput(`/connect -notls 127.0.0.1 ${irc.port} #honk`);
  await until(() => joined("#honk"));
  m.handleInput("/join #locked sekrit");
  await until(() => joined("#locked"));
  m.runCommandOn(ID, "/disconnect");
  await until(() => server()?.status === "disconnected");
  expect(m.rememberedServers()[0]?.keys).toEqual({ "#locked": "sekrit" });
  const before = joins().length;
  m.runCommandOn(ID, "/connect");
  await until(() => joined("#locked"));
  expect(joins().slice(before).some((l) => l.includes("sekrit"))).toBe(true);
});

test("closing the channel forgets its key", async () => {
  m.handleInput(`/connect -notls 127.0.0.1 ${irc.port} #honk`);
  await until(() => joined("#honk"));
  m.handleInput("/join #locked sekrit");
  await until(() => joined("#locked"));
  m.runCommandOn(ID, "/part #locked");
  await Bun.sleep(0);
  expect(m.rememberedServers()[0]?.keys).toBeUndefined();
});

test("state.json is readable only by you", () => {
  const path = join(mkdtempSync(join(tmpdir(), "honk-keys-")), "state.json");
  saveState(path, emptyState());
  if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
});

test("a key from a link on the command line is not saved until you press Enter to join its channel", async () => {
  const config = { id: ID, host: ID, port: irc.port, tls: false, nick: "goose", channels: ["#honk"], autoConnect: true };
  m.addServer(config, [], {}, "remembered");
  m.waitToJoin(ID, ["#locked"], { "#locked": "sekrit" });
  await until(() => joined("#honk"));
  expect(m.rememberedServers()[0]).toMatchObject({ channels: ["#honk"] });
  expect(m.rememberedServers()[0]?.keys).toBeUndefined();
});

test("a link on the command line does not replace a saved key", async () => {
  const config = { id: ID, host: ID, port: irc.port, tls: false, nick: "goose", channels: ["#locked"], channelKeys: { "#locked": "sekrit" }, autoConnect: true };
  m.addServer(config, [], {}, "remembered");
  m.waitToJoin(ID, ["#locked"], { "#locked": "wrong" });
  await until(() => joined("#locked"));
  expect(joins()).toEqual(["JOIN #locked sekrit"]);
  expect(m.rememberedServers()[0]?.keys).toEqual({ "#locked": "sekrit" });
});

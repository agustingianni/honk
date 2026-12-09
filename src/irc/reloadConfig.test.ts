import { afterEach, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { readConfigServers } from "../config.ts";
import { tempDir } from "../testTempDir.ts";
import type { ServerConfig } from "../types.ts";
import { IrcManager, NO_CLIENT_CHANGES, needsReconnect } from "./manager.ts";
import { findBuffer } from "./buffers.ts";
import { fileEntry } from "./testReload.ts";

let alpha: FakeIrcd;
let beta: FakeIrcd;
let m: IrcManager;
let configPath: string;

const ids = () => m.getSnapshot().servers.map((s) => s.id);
/** Waits for the snapshot, which the manager rebuilds in a microtask. */
const settle = () => Bun.sleep(0);
const server = (id: string) => m.getSnapshot().servers.find((s) => s.id === id);
const inChannel = (irc: FakeIrcd, channel: string, nick = "goose") => irc.channelList()[channel]?.includes(nick) ?? false;

/** A config entry on fakeircd: plain text, so "tls": false. */
const entry = (id: string, irc: FakeIrcd, channels = ["#honk"]): ServerConfig => ({
  id,
  name: id,
  host: "127.0.0.1",
  port: irc.port,
  tls: false,
  nick: "goose",
  channels,
});

function writeConfig(servers: ServerConfig[]): void {
  writeFileSync(configPath, JSON.stringify({ servers: servers.map(fileEntry) }, null, 2));
}

/** /reload, and the line it says. */
function reload(): string | undefined {
  const [line] = m.reloadConfig(NO_CLIENT_CHANGES).lines;
  return line?.text;
}

/** honk as it starts with one server, "otw" on alpha, in #honk. beta waits. */
async function startOnAlpha(before?: () => void): Promise<void> {
  alpha = await FakeIrcd.start({ network: "alpha" });
  beta = await FakeIrcd.start({ network: "beta" });
  before?.();
  configPath = join(tempDir("reload"), "config.json");
  m = new IrcManager({ configPath });
  writeConfig([entry("otw", alpha)]);
  // As honk starts: the servers as the config file reader gives them.
  for (const s of readConfigServers(configPath)) m.addServer(s);
  await until(() => inChannel(alpha, "#honk") || inChannel(alpha, "#honk", "goose_"));
}

afterEach(async () => {
  m?.disconnectAll();
  await alpha?.stop();
  await beta?.stop();
  alpha = undefined as unknown as FakeIrcd;
  beta = undefined as unknown as FakeIrcd;
});

// The lines name a server by the name its network gave (fakeircd's "alpha"), as the sidebar does.
test("a server whose host or port changed connects again, to the new place", async () => {
  await startOnAlpha();
  writeConfig([entry("otw", beta)]);
  expect(reload()).toBe(`Reloaded ${configPath}: reconnected alpha.`);
  await until(() => inChannel(beta, "#honk") && !inChannel(alpha, "#honk"));
  expect(ids()).toEqual(["otw"]);
  expect(server("otw")!.config.port).toBe(beta.port);
});

test("a new entry opens and connects; a removed one closes", async () => {
  await startOnAlpha();
  writeConfig([entry("lab", beta, ["#lab"])]);
  expect(reload()).toBe(`Reloaded ${configPath}: opened lab, closed alpha.`);
  await until(() => inChannel(beta, "#lab") && !inChannel(alpha, "#honk"));
  expect(ids()).toEqual(["lab"]);
});

test("an entry put back opens its server again, with its DMs and pins, after /reload closed it", async () => {
  await startOnAlpha();
  m.setActive("otw", "#honk");
  m.handleInput("/query bob");
  await until(() => Boolean(findBuffer(server("otw"), "bob")));
  m.pin("otw", "#honk");
  writeConfig([]);
  expect(reload()).toBe(`Reloaded ${configPath}: closed alpha.`);
  await until(() => !inChannel(alpha, "#honk"));
  writeConfig([entry("otw", alpha)]);
  expect(reload()).toBe(`Reloaded ${configPath}: opened otw.`);
  await until(() => inChannel(alpha, "#honk"));
  expect(ids()).toEqual(["otw"]);
  expect(findBuffer(server("otw"), "bob")?.kind).toBe("dm");
  expect(m.getSnapshot().pins.map((p) => [p.serverId, p.buffer])).toEqual([["otw", "#honk"]]);
});

test("a server you closed stays closed at /reload, also with its entry still there", async () => {
  await startOnAlpha();
  m.closeServer("otw");
  await until(() => !inChannel(alpha, "#honk"));
  writeConfig([entry("otw", alpha, ["#honk", "#more"])]);
  expect(reload()).toBe(`Nothing changed in ${configPath}.`);
  await settle();
  expect(ids()).toEqual([]);
});

test("a new entry is named by its name, not its id", async () => {
  await startOnAlpha();
  writeConfig([entry("otw", alpha), { ...entry("lab", beta, ["#lab"]), name: "Lab Net" }]);
  expect(reload()).toBe(`Reloaded ${configPath}: opened Lab Net.`);
});

test("a new channel is joined without a new connection", async () => {
  await startOnAlpha();
  const clients = alpha.clientList().map((c) => c.id);
  writeConfig([entry("otw", alpha, ["#honk", "#more"])]);
  expect(reload()).toBe(`Reloaded ${configPath}: updated alpha.`);
  await until(() => inChannel(alpha, "#more"));
  expect(alpha.clientList().map((c) => c.id)).toEqual(clients);
});

test("#445: new altNicks need no new connection, and the next login uses them", async () => {
  await startOnAlpha();
  const clients = alpha.clientList().map((c) => c.id);
  writeConfig([{ ...entry("otw", alpha), altNicks: ["gooseirc"] }]);
  expect(reload()).toBe(`Reloaded ${configPath}: updated alpha.`);
  await settle();
  expect(alpha.clientList().map((c) => c.id)).toEqual(clients);
  // A /connect keeps the Session: its next login must still read the new list.
  alpha.refusedNicks.set("goose", "433");
  await m.connectServer("otw");
  await until(() => alpha.channelList()["#honk"]?.includes("gooseirc") ?? false);
});

test('#545: a server\'s own "images" applies at once, with no new connection', async () => {
  await startOnAlpha();
  const clients = alpha.clientList().map((c) => c.id);
  expect(m.previewRoute("otw").kind).toBe("on");
  writeConfig([{ ...entry("otw", alpha), images: { preview: "off" } }]);
  expect(reload()).toBe(`Reloaded ${configPath}: updated alpha.`);
  expect(m.previewRoute("otw").kind).toBe("off");
  writeConfig([entry("otw", alpha)]);
  expect(reload()).toBe(`Reloaded ${configPath}: updated alpha.`);
  expect(m.previewRoute("otw").kind).toBe("on");
  await settle();
  expect(alpha.clientList().map((c) => c.id)).toEqual(clients);
});

test('#469: "regainNick": false stops the wait for your nick at once', async () => {
  // A ghost holds goose: honk logs in as goose_ and watches goose.
  await startOnAlpha(() => {
    alpha.monitorLimit = 100;
    alpha.join("goose", "#elsewhere");
  });
  await until(() => alpha.received.some((l) => l.raw === "MONITOR + goose"));
  writeConfig([{ ...entry("otw", alpha), regainNick: false }]);
  expect(reload()).toBe(`Reloaded ${configPath}: updated alpha.`);
  await until(() => alpha.received.some((l) => l.raw === "MONITOR - goose"));
  alpha.quit("goose", "Ping timeout");
  alpha.say("alice", "#honk", "after");
  await until(() => findBuffer(server("otw"), "#honk")?.messages.some((x) => x.text === "after") ?? false);
  expect(alpha.received.filter((l) => l.raw === "NICK goose")).toHaveLength(1);
});

test("#363: new onConnect lines need no new connection, and the next login runs them", async () => {
  await startOnAlpha();
  const clients = alpha.clientList().map((c) => c.id);
  writeConfig([{ ...entry("otw", alpha), onConnect: ["/raw MODE goose +x"] }]);
  expect(reload()).toBe(`Reloaded ${configPath}: updated alpha.`);
  await settle();
  expect(alpha.clientList().map((c) => c.id)).toEqual(clients);
  expect(alpha.received.some((l) => l.raw === "MODE goose +x")).toBe(false);
  await m.connectServer("otw");
  await until(() => alpha.received.some((l) => l.raw === "MODE goose +x"));
});

test("the same file changes nothing", async () => {
  await startOnAlpha();
  expect(reload()).toBe(`Nothing changed in ${configPath}.`);
});

test("a file honk can't read changes nothing, and says why", async () => {
  await startOnAlpha();
  writeFileSync(configPath, "{ not json");
  const said = reload();
  expect(said).toStartWith(`${configPath} is not valid JSON:`);
  expect(said).toEndWith(". Nothing changed.");
  expect(ids()).toEqual(["otw"]);
  expect(inChannel(alpha, "#honk")).toBe(true);
});

test("a server added with /connect stays, since the file never had it", async () => {
  await startOnAlpha();
  m.addServer({ ...entry("lab", beta), autoConnect: false }, [], {}, "new");
  expect(reload()).toBe(`Nothing changed in ${configPath}.`);
  await settle();
  expect(ids()).toEqual(["otw", "lab"]);
});

test("a disconnected server takes the new config, and stays disconnected", async () => {
  await startOnAlpha();
  m.disconnectServer("otw");
  await until(() => !inChannel(alpha, "#honk"));
  writeConfig([entry("otw", beta)]);
  expect(reload()).toBe(`Reloaded ${configPath}: updated alpha.`);
  await Bun.sleep(50);
  expect(inChannel(beta, "#honk")).toBe(false);
  expect(server("otw")!.config.port).toBe(beta.port);
});

test("a missing file changes nothing: every server would close", async () => {
  await startOnAlpha();
  rmSync(configPath);
  expect(reload()).toBe(`${configPath} does not exist. Nothing changed.`);
  expect(ids()).toEqual(["otw"]);
});

test("a connected server keeps the nick the server knows, such as one from /nick", async () => {
  await startOnAlpha();
  m.runCommandOn("otw", "/nick goose2");
  await until(() => server("otw")?.nick === "goose2");
  writeConfig([entry("otw", alpha, ["#honk", "#more"])]);
  expect(reload()).toBe(`Reloaded ${configPath}: updated alpha.`);
  await settle();
  expect(server("otw")!.nick).toBe("goose2");
  await until(() => alpha.channelList()["#more"]?.includes("goose2") ?? false);
});

test("the command line still applies: --nick from the start does not reconnect", async () => {
  alpha = await FakeIrcd.start({ network: "alpha" });
  beta = await FakeIrcd.start({ network: "beta" });
  configPath = join(tempDir("reload"), "config.json");
  const startArgs = ["--server", "127.0.0.1", "--port", String(alpha.port), "--no-tls", "--nick", "other"];
  m = new IrcManager({ configPath, startArgs });
  writeConfig([entry("otw", alpha)]);
  for (const s of readConfigServers(configPath, startArgs)) m.addServer(s);
  await until(() => alpha.channelList()["#honk"]?.includes("other") ?? false);
  expect(reload()).toBe(`Nothing changed in ${configPath}.`);
});

test("when the file takes a server you added, the file's pin wins over the one it came with", async () => {
  configPath = join(tempDir("reload"), "config.json");
  m = new IrcManager({ configPath });
  const lab: ServerConfig = { id: "lab", host: "lab.example", port: 6697, tls: true, nick: "goose", channels: [], autoConnect: false };
  m.addServer({ ...lab, tlsFingerprint: "aa".repeat(32) }, [], {}, "remembered");
  writeConfig([{ ...lab, tlsFingerprint: "bb".repeat(32) }]);
  expect(reload()).toBe(`Reloaded ${configPath}: updated lab.`);
  await settle();
  expect(server("lab")!.config.tlsFingerprint).toBe(readConfigServers(configPath)[0]!.tlsFingerprint!);
});

test("needsReconnect: by the keys a Session reads, and ports by their defaults", () => {
  const a: ServerConfig = { id: "x", host: "irc.example", nick: "goose", channels: ["#a"] };
  expect(needsReconnect(a, { ...a, channels: ["#b"], name: "X" })).toBe(false);
  expect(needsReconnect(a, { ...a, port: 6697, tls: true })).toBe(false);
  expect(needsReconnect(a, { ...a, allowPlaintextPassword: false })).toBe(false);
  expect(needsReconnect(a, { ...a, host: "IRC.example" })).toBe(false);
  expect(needsReconnect(a, { ...a, port: 6667 })).toBe(true);
  expect(needsReconnect(a, { ...a, username: "goose/otw" })).toBe(true);
  expect(needsReconnect(a, { ...a, altNicks: ["goose_"] })).toBe(false);
  expect(needsReconnect(a, { ...a, images: { preview: "off" } })).toBe(false);
  expect(needsReconnect(a, { ...a, password: "hunter2", authMethod: "sasl" })).toBe(true);
});

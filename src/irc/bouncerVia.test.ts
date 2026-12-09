import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import type { ServerConfig } from "../types.ts";
import { serverVia } from "../ui/display.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { reloadWith, testConfigPath } from "./testReload.ts";
import { findBuffer } from "./buffers.ts";

let irc: FakeIrcd;
let m: IrcManager;
let configPath: string;

const alpha = () => m.getSnapshot().servers.find((s) => s.id === "alpha");

/** Connects honk to the fake server and waits for the MOTD: the caps and the 005 lines came before it. */
async function connect(): Promise<void> {
  m.addServer({ id: "alpha", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", autoConnect: false });
  await m.connectServer("alpha");
  await until(() => findBuffer(alpha(), STATUS_BUFFER)?.messages.some((x) => x.text === "- Welcome to alpha.") === true);
}

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "alpha" });
  irc.motd = ["Welcome to alpha."];
  configPath = testConfigPath();
  m = new IrcManager({ configPath });
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

test("a direct connection has no Bouncer", async () => {
  await connect();
  expect(alpha()?.bouncer).toBeUndefined();
});

test("soju is found by its BOUNCER_NETID", async () => {
  irc.bouncerNetId = "1";
  await connect();
  await until(() => alpha()?.bouncer === "soju");
});

test("ZNC is found by its caps", async () => {
  irc.extraCaps.push("znc.in/batch", "znc.in/server-time-iso");
  await connect();
  await until(() => alpha()?.bouncer === "ZNC");
});

test("the Bouncer stays after a disconnect, so the row does not change while honk reconnects", async () => {
  irc.bouncerNetId = "1";
  await connect();
  await until(() => alpha()?.bouncer === "soju");
  m.disconnectServer("alpha");
  await until(() => alpha()?.status !== "connected");
  expect(alpha()?.bouncer).toBe("soju");
});

test("a new host in the config forgets the Bouncer: the next connection says", async () => {
  irc.bouncerNetId = "1";
  await connect();
  await until(() => alpha()?.bouncer === "soju");
  m.disconnectServer("alpha");
  expect(reloadWith(m, configPath, [{ ...alpha()!.config, host: "irc.example.net" }])).toBe(`Reloaded ${configPath}: updated alpha.`);
  await until(() => alpha()?.config.host === "irc.example.net");
  expect(alpha()?.bouncer).toBeUndefined();
});

test("the config's via, then a soju username's host, win over the Bouncer found", () => {
  const config: ServerConfig = { id: "a", host: "bnc.example.net", nick: "goose" };
  expect(serverVia({ config })).toBeUndefined();
  expect(serverVia({ config, bouncer: "soju" })).toBe("soju");
  expect(serverVia({ config: { ...config, username: "goose/libera" }, bouncer: "soju" })).toBe("bnc.example.net");
  expect(serverVia({ config: { ...config, username: "goose/libera", via: "home" }, bouncer: "soju" })).toBe("home");
});

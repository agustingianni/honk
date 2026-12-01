import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import type { ServerConfig } from "../types.ts";
import { IrcManager, viaOf } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";

let irc: FakeIrcd;
let m: IrcManager;

const alpha = () => m.getSnapshot().servers.find((s) => s.id === "alpha");

/** Connects honk to the fake server and waits for the MOTD: the caps and the 005 lines came before it. */
async function connect(): Promise<void> {
  m.addServer({ id: "alpha", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", autoConnect: false });
  await m.connectServer("alpha");
  await until(() => alpha()?.buffers[STATUS_BUFFER]?.messages.some((x) => x.text === "- Welcome to alpha.") === true);
}

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "alpha" });
  irc.motd = ["Welcome to alpha."];
  m = new IrcManager();
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

test("a direct connection shows no via", async () => {
  await connect();
  expect(alpha()?.via).toBeUndefined();
});

test("a soju connection shows via soju, found by its BOUNCER_NETID", async () => {
  irc.bouncerNetId = "1";
  await connect();
  await until(() => alpha()?.via === "soju");
});

test("a ZNC connection shows via ZNC, found by its caps", async () => {
  irc.extraCaps.push("znc.in/batch", "znc.in/server-time-iso");
  await connect();
  await until(() => alpha()?.via === "ZNC");
});

test("the via stays after a disconnect, so the row does not change while honk reconnects", async () => {
  irc.bouncerNetId = "1";
  await connect();
  await until(() => alpha()?.via === "soju");
  m.disconnectServer("alpha");
  await until(() => alpha()?.status !== "connected");
  expect(alpha()?.via).toBe("soju");
});

test("a new host in the config forgets the Bouncer: the next connection says", async () => {
  irc.bouncerNetId = "1";
  await connect();
  await until(() => alpha()?.via === "soju");
  m.disconnectServer("alpha");
  m.addServer({ id: "alpha", host: "irc.example.net", nick: "goose", autoConnect: false });
  await until(() => alpha()?.config.host === "irc.example.net");
  expect(alpha()?.via).toBeUndefined();
});

test("the config's via, then a soju username's host, win over the Bouncer found", () => {
  const config: ServerConfig = { id: "a", host: "bnc.example.net", nick: "goose" };
  expect(viaOf(config, undefined)).toBeUndefined();
  expect(viaOf(config, "soju")).toBe("soju");
  expect(viaOf({ ...config, username: "goose/libera" }, "soju")).toBe("bnc.example.net");
  expect(viaOf({ ...config, username: "goose/libera", via: "home" }, "soju")).toBe("home");
});

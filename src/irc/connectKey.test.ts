import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { findBuffer } from "./buffers.ts";

/** The key in an irc:// link: "/connect irc://host/#secret?key123" (#319). */

let irc: FakeIrcd;
let m: IrcManager;

const ID = "127.0.0.1";
const server = () => m.getSnapshot().servers.find((s) => s.id === ID);
const joined = (channel: string) => (findBuffer(server(), channel)?.users.length ?? 0) > 0;
const joins = () => irc.received.filter((l) => l.command === "JOIN").map((l) => l.raw);

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "Wargames" });
  irc.setKey("#secret", "key123");
  irc.setKey("#vault", "k2");
  irc.setKey("#a[b]", "k3");
  m = new IrcManager();
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

test("a typed /connect of a link joins its channel with its key, and remembers both, as it remembers the server", async () => {
  m.handleInput(`/connect irc://127.0.0.1:${irc.port}/#secret?key123`);
  await until(() => joined("#secret"));
  expect(joins()).toEqual(["JOIN #secret key123"]);
  expect(m.rememberedServers()[0]?.channels).toEqual(["#secret"]);
  expect(m.rememberedServers()[0]?.channelKeys).toEqual({ "#secret": "key123" });
});

test("on a server honk is connected to, the link joins its channel with its key", async () => {
  m.handleInput(`/connect -notls 127.0.0.1 ${irc.port} #honk`);
  await until(() => joined("#honk"));
  m.handleInput(`/connect irc://127.0.0.1:${irc.port}/#vault?k2`);
  await until(() => joined("#vault"));
  expect(joins()).toEqual(["JOIN #honk", "JOIN #vault k2"]);
});

test("the key still matches after the server's CASEMAPPING arrives: ascii keeps [ apart from {", async () => {
  m.handleInput(`/connect irc://127.0.0.1:${irc.port}/%23a%5Bb%5D?k3`);
  await until(() => joined("#a[b]"));
  expect(joins()).toEqual(["JOIN #a[b] k3"]);
});

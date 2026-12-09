import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { act } from "react";
import { renderApp } from "../testApp.tsx";
import { IrcManager } from "./manager.ts";
import { findBuffer } from "./buffers.ts";

/**
 * A link on the command line, such as `honk ircs://irc.libera.chat/#trap`, comes from
 * a web page: honk opens its channels but joins one only when you press Enter there.
 */

let irc: FakeIrcd;
let m: IrcManager;

const ID = "libera";
const server = () => m.getSnapshot().servers.find((s) => s.id === ID);
const texts = (buffer: string) => findBuffer(server(), buffer)?.messages.map((x) => x.text) ?? [];
const joined = (channel: string) => (findBuffer(server(), channel)?.users.length ?? 0) > 0;
const joins = () => irc.received.filter((l) => l.command === "JOIN").map((l) => l.raw);

/** A new honk with the config channel #honk, started with the link ircs://host/#secret?key123. */
function start(): void {
  m = new IrcManager();
  m.addServer(
    { id: ID, name: "Libera", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#honk"] },
    [],
    undefined,
    "new",
  );
  // #honk is a config channel too: it joins as before.
  m.waitToJoin(ID, ["#secret", "#honk"], { "#secret": "key123" });
}

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "Libera" });
  irc.setKey("#secret", "key123");
  start();
  await until(() => joined("#honk"));
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

test("a link's channel opens on screen and sends no JOIN until Enter, then joins with the link's key", async () => {
  expect(joins()).toEqual(["JOIN #honk"]);
  expect(m.getSnapshot().active).toEqual({ serverId: ID, buffer: "#secret" });
  expect(texts("#secret")).toContain("Press Enter to join #secret on Libera.");
  expect(findBuffer(server(), "#secret")?.joinOnEnter).toBe(true);

  m.handleInput("");
  await until(() => joined("#secret"));
  expect(joins()).toEqual(["JOIN #honk", "JOIN #secret key123"]);
  expect(findBuffer(server(), "#secret")?.joinOnEnter).toBeFalsy();
});

test("Enter while honk connects joins the channel once it is logged in", async () => {
  m.disconnectAll();
  irc.received.length = 0;
  start();
  m.handleInput("");
  await until(() => joined("#secret"));
  expect(joins()).toEqual(["JOIN #secret,#honk key123"]);
});

test("a link that names a channel twice shows its line once", async () => {
  m.waitToJoin(ID, ["#a", "#A"]);
  await until(() => texts("#a").length > 0);
  expect(texts("#a").filter((t) => t.startsWith("Press Enter"))).toHaveLength(1);
});

test("text typed before Enter is not sent", () => {
  m.handleInput("hello");
  expect(irc.received.some((l) => l.command === "PRIVMSG")).toBe(false);
});

test("a link's channel is not remembered and not joined on reconnect before Enter", async () => {
  expect(m.rememberedServers()[0]?.channels).toEqual(["#honk"]);
  m.disconnectAll();
  await m.connectServer(ID);
  await until(() => joins().length === 2);
  expect(joins()).toEqual(["JOIN #honk", "JOIN #honk"]);
});

test("in honk, Enter on the empty input of the link's channel joins it", async () => {
  const app = await renderApp({ off: "no Log in this test" }, m);
  try {
    expect(await app.screen()).toContain("Press Enter to join #secret...");
    await act(async () => app.mockInput.pressEnter());
    await until(() => joined("#secret"));
    expect(joins()).toEqual(["JOIN #honk", "JOIN #secret key123"]);
  } finally {
    await app.destroy();
  }
});

/** A second honk that had `saved` on screen when it quit, started with a link to `linked`. */
async function restart(saved: string, linked: string): Promise<IrcManager> {
  m.disconnectAll();
  m = new IrcManager();
  m.restoreActive({ serverId: ID, buffer: saved });
  m.addServer(
    { id: ID, name: "Libera", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#honk", "#go"] },
    [],
    undefined,
    "new",
  );
  m.waitToJoin(ID, [linked]);
  await until(() => joined("#honk") && joined("#go"));
  return m;
}

test("the link's channel is on screen, not the buffer you had when honk quit", async () => {
  await restart("#honk", "#secret");
  expect(m.getSnapshot().active).toEqual({ serverId: ID, buffer: "#secret" });
});

test("a link to a channel the config joins anyway shows that channel once it joins", async () => {
  await restart("#honk", "#go");
  expect(m.getSnapshot().active).toEqual({ serverId: ID, buffer: "#go" });
});

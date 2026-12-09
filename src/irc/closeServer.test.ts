import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { bufferNames } from "../testFixtures.ts";
import { findBuffer } from "./buffers.ts";

/** Closing a server: /close in its *status, the omnibox, and Alt+W (closeActive). */

let alpha: FakeIrcd;
let beta: FakeIrcd;
let m: IrcManager;

const ids = () => m.getSnapshot().servers.map((s) => s.id);
const active = () => m.getSnapshot().active;
const server = (id: string) => m.getSnapshot().servers.find((s) => s.id === id);
const texts = (id: string, buffer: string) => findBuffer(server(id), buffer)?.messages.map((x) => x.text) ?? [];
/** Waits for the snapshot, which the manager updates in a microtask. */
const settle = () => Bun.sleep(0);

beforeEach(async () => {
  alpha = await FakeIrcd.start({ network: "alpha" });
  beta = await FakeIrcd.start({ network: "beta" });
  m = new IrcManager();
  for (const [id, irc] of [
    ["alpha", alpha],
    ["beta", beta],
  ] as const) {
    m.addServer({ id, name: id, host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#honk"], autoConnect: false });
  }
  await m.connectServer("alpha");
  await m.connectServer("beta");
  await until(() => Boolean(findBuffer(server("alpha"), "#honk") && findBuffer(server("beta"), "#honk")));
});

afterEach(async () => {
  m.disconnectAll();
  await alpha.stop();
  await beta.stop();
});

test("/close in *status sends QUIT, removes the server, and shows the *status of the server above", async () => {
  m.setActive("beta", STATUS_BUFFER);
  const quit = beta.waitFor((l) => l.command === "QUIT");
  m.handleInput("/close");
  await settle();
  expect(ids()).toEqual(["alpha"]);
  expect(active()).toEqual({ serverId: "alpha", buffer: STATUS_BUFFER });
  expect((await quit).params).toEqual(["Leaving"]);
});

test("closing the first server shows the *status of the one below", async () => {
  m.setActive("alpha", STATUS_BUFFER);
  m.handleInput("/close");
  await settle();
  expect(ids()).toEqual(["beta"]);
  expect(active()).toEqual({ serverId: "beta", buffer: STATUS_BUFFER });
});

test("closing a server you are not looking at keeps the screen where it is", async () => {
  m.setActive("alpha", "#honk");
  m.runCommandOn("beta", "/close");
  await settle();
  expect(ids()).toEqual(["alpha"]);
  expect(active()).toEqual({ serverId: "alpha", buffer: "#honk" });
});

test("a closed server's connection ends", async () => {
  m.runCommandOn("beta", "/close");
  await until(() => beta.clientList().length === 0);
  expect(server("beta")).toBeUndefined();
});

test("a closed server's DMs stay in openDms, which honk saves, so they open again at the next start", async () => {
  m.runCommandOn("beta", "/query erin");
  await until(() => Boolean(findBuffer(server("beta"), "erin")));
  m.runCommandOn("beta", "/close");
  await settle();
  expect(ids()).toEqual(["alpha"]);
  expect(m.openDms()).toEqual({ beta: ["erin"] });
});

test("closing the last server leaves no servers, and /close then says so", async () => {
  m.runCommandOn("alpha", "/close");
  m.runCommandOn("beta", "/close");
  await settle();
  expect(ids()).toEqual([]);
  expect(active()).toBeNull();
  m.handleInput("/close");
  await settle();
  expect(m.getSnapshot().notices.map((x) => x.text)).toEqual(["There is no server to close here."]);
});

test("Alt+W in the *status of a connected server only says how to close it", async () => {
  m.setActive("beta", STATUS_BUFFER);
  m.closeActive();
  await settle();
  expect(ids()).toEqual(["alpha", "beta"]);
  expect(texts("beta", STATUS_BUFFER).at(-1)).toBe("beta is connected. Type /close to disconnect and close it.");
});

test("Alt+W in the *status of a disconnected server closes it", async () => {
  m.disconnectServer("beta");
  m.setActive("beta", STATUS_BUFFER);
  m.closeActive();
  await settle();
  expect(ids()).toEqual(["alpha"]);
});

test("Alt+W in a channel closes the channel", async () => {
  m.setActive("beta", "#honk");
  const part = beta.waitFor((l) => l.command === "PART");
  m.closeActive();
  await settle();
  expect(bufferNames(server("beta"))).toEqual([STATUS_BUFFER]);
  expect((await part).params).toEqual(["#honk"]);
});

test("/part in *status still says to use it inside a channel or DM", async () => {
  m.setActive("beta", STATUS_BUFFER);
  m.handleInput("/part");
  await settle();
  expect(texts("beta", STATUS_BUFFER)).toContain("Use /part inside a channel or DM.");
  expect(ids()).toEqual(["alpha", "beta"]);
});

test("/close *status typed in a channel does not close the server", async () => {
  m.setActive("beta", "#honk");
  m.handleInput("/close *status");
  await settle();
  expect(ids()).toEqual(["alpha", "beta"]);
  expect(texts("beta", "#honk")).toContain("Use /close inside a channel or DM.");
});

test("a real server with the id \"local\" can be closed", async () => {
  m.addServer({ id: "local", name: "local", host: "127.0.0.1", port: alpha.port, tls: false, nick: "goose", autoConnect: false });
  m.runCommandOn("local", "/close");
  await settle();
  expect(ids()).toEqual(["alpha", "beta"]);
});

test("/connect to the host of a closed server brings it back with its config and DMs", async () => {
  m.runCommandOn("alpha", "/query erin");
  m.runCommandOn("alpha", "/close");
  await until(() => alpha.clientList().length === 0);
  m.setActive("beta", STATUS_BUFFER);
  m.handleInput(`/connect 127.0.0.1 ${alpha.port}`);
  // Its id and its config channel (#honk) come back, and so does the DM.
  await until(() => Boolean(findBuffer(server("alpha"), "#honk")));
  expect(ids()).toEqual(["beta", "alpha"]);
  expect(bufferNames(server("alpha"))).toContain("erin");
  expect(active()?.serverId).toBe("alpha");
});

test("closeSoftly (the sidebar's close mark) leaves a connected server open, and closes a disconnected one", async () => {
  expect(m.closeSoftly("beta", STATUS_BUFFER)).toBe(false);
  await settle();
  expect(ids()).toEqual(["alpha", "beta"]);
  m.disconnectServer("beta");
  expect(m.closeSoftly("beta", STATUS_BUFFER)).toBe(true);
  await settle();
  expect(ids()).toEqual(["alpha"]);
});

import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import type { ActiveBuffer, ServerConfig } from "../types.ts";

/** The buffer on screen when honk quit opens again at the next start (see restoreActive). */

let alpha: FakeIrcd;
let beta: FakeIrcd;
let m: IrcManager;

const at = (serverId: string, buffer: string): ActiveBuffer => ({ serverId, buffer });
const active = () => m.getSnapshot().active;
/** Waits for the snapshot, which the manager updates in a microtask. */
const settle = () => Bun.sleep(0);
const joined = (id: string, channel: string) =>
  Boolean(m.getSnapshot().servers.find((s) => s.id === id)?.buffers[channel]);

function config(id: string, irc: FakeIrcd, extra: Partial<ServerConfig> = {}): ServerConfig {
  return { id, name: id, host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#go", "#rust"], autoConnect: false, ...extra };
}

/** A new honk with alpha and beta that starts with `saved` on screen, as at startup. */
async function start(saved: ActiveBuffer | null, pins: ActiveBuffer[] = []): Promise<void> {
  m = new IrcManager();
  m.restorePins(pins);
  m.restoreActive(saved);
  m.addServer(config("alpha", alpha));
  m.addServer(config("beta", beta));
  await m.connectServer("alpha");
  await m.connectServer("beta");
  await until(() => joined("alpha", "#rust") && joined("beta", "#rust"));
}

beforeEach(async () => {
  alpha = await FakeIrcd.start({ network: "alpha" });
  beta = await FakeIrcd.start({ network: "beta" });
});

afterEach(async () => {
  m.disconnectAll();
  await alpha.stop();
  await beta.stop();
});

test("a saved channel of the config opens when it joins, not the first channel", async () => {
  m = new IrcManager();
  m.restoreActive(at("beta", "#rust"));
  m.addServer(config("alpha", alpha));
  m.addServer(config("beta", beta));
  // Before the join: beta's *status, and the channel is still the one to save.
  await settle();
  expect(active()).toEqual(at("beta", STATUS_BUFFER));
  expect(m.activeToSave()).toEqual(at("beta", "#rust"));
  await m.connectServer("alpha");
  await m.connectServer("beta");
  await until(() => joined("alpha", "#rust") && joined("beta", "#rust"));
  await until(() => active()?.buffer === "#rust");
  expect(active()).toEqual(at("beta", "#rust"));
  expect(m.activeToSave()).toEqual(at("beta", "#rust"));
});

test("a saved *status, pin, or DM opens at once", async () => {
  await start(at("beta", STATUS_BUFFER));
  expect(active()).toEqual(at("beta", STATUS_BUFFER));
  m.disconnectAll();

  await start(at("alpha", "#honk"), [at("alpha", "#honk")]);
  expect(active()).toEqual(at("alpha", "#honk"));
  m.disconnectAll();

  m = new IrcManager();
  m.restoreActive(at("beta", "erin"));
  m.addServer(config("alpha", alpha));
  m.addServer(config("beta", beta), ["erin"]);
  await settle();
  expect(active()).toEqual(at("beta", "erin"));
});

test("a saved buffer that is gone is forgotten: the first channel opens, as before", async () => {
  await start(at("beta", "#gone"));
  await until(() => active()?.buffer !== STATUS_BUFFER);
  expect(active()).toEqual(at("alpha", "#go"));

  m.disconnectAll();
  await start(at("gamma", "#rust"));
  await until(() => active()?.buffer !== STATUS_BUFFER);
  expect(active()).toEqual(at("alpha", "#go"));
});

test("a buffer you pick before the saved channel joins keeps the focus", async () => {
  m = new IrcManager();
  m.restoreActive(at("beta", "#rust"));
  m.addServer(config("alpha", alpha));
  m.addServer(config("beta", beta));
  m.setActive("alpha", STATUS_BUFFER);
  expect(m.activeToSave()).toEqual(at("alpha", STATUS_BUFFER));
  await m.connectServer("beta");
  await until(() => joined("beta", "#rust"));
  expect(active()).toEqual(at("alpha", STATUS_BUFFER));
});

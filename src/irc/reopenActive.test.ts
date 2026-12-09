import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import type { NamedBuffer, ServerConfig } from "../types.ts";
import { at } from "../testFixtures.ts";
import { findBuffer } from "./buffers.ts";

/** The buffer on screen when honk quit opens again at the next start (see restoreActive). */

let alpha: FakeIrcd;
let beta: FakeIrcd;
let m: IrcManager;

/** A Buffer as state.json saves it: by name. */
const named = (serverId: string, buffer: string): NamedBuffer => ({ serverId, buffer });
const active = () => m.getSnapshot().active;
/** Waits for the snapshot, which the manager updates in a microtask. */
const settle = () => Bun.sleep(0);
/** True when `channel` on `id` is open, dimmed: honk is not in it (refused, or kicked). */
const dimmed = (id: string, channel: string) =>
  findBuffer(m.getSnapshot().servers.find((s) => s.id === id), channel)?.kicked === true;
const joined = (id: string, channel: string) =>
  Boolean(findBuffer(m.getSnapshot().servers.find((s) => s.id === id), channel));

function config(id: string, irc: FakeIrcd, extra: Partial<ServerConfig> = {}): ServerConfig {
  return { id, name: id, host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#go", "#rust"], autoConnect: false, ...extra };
}

/**
 * A new honk with alpha and beta that starts with `saved` on screen, as at startup
 * (index.tsx restores only a buffer of a startup server). Not connected yet.
 */
async function start(saved: NamedBuffer | null, opts: { pins?: NamedBuffer[]; betaDms?: string[] } = {}): Promise<void> {
  m = new IrcManager();
  m.restorePins(opts.pins ?? []);
  if (saved) m.restoreActive(saved);
  m.addServer(config("alpha", alpha));
  m.addServer(config("beta", beta), opts.betaDms);
  await settle();
}

async function connect(): Promise<void> {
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
  await start(named("beta", "#rust"));
  // Before the join: beta's *status, and the channel is still the one to save.
  expect(active()).toEqual(at("beta", STATUS_BUFFER));
  expect(m.activeToSave()).toEqual(named("beta", "#rust"));
  await connect();
  await until(() => active()?.buffer === "#rust");
  expect(active()).toEqual(at("beta", "#rust"));
  expect(m.activeToSave()).toEqual(named("beta", "#rust"));
});

test("a saved pin or DM opens at once", async () => {
  await start(named("alpha", "#honk"), { pins: [named("alpha", "#honk")] });
  expect(active()).toEqual(at("alpha", "#honk"));
  await start(named("beta", "erin"), { betaDms: ["erin"] });
  expect(active()).toEqual(at("beta", "erin"));
});

test("a saved DM that opens at once is saved again, before the focus moves", async () => {
  await start(named("beta", "erin"), { betaDms: ["erin"] });
  expect(m.activeToSave()).toEqual(named("beta", "erin"));
});

test("a saved *status opens at once, and the first channel then takes the focus, as before", async () => {
  await start(named("beta", STATUS_BUFFER));
  expect(active()).toEqual(at("beta", STATUS_BUFFER));
  await connect();
  expect(active()).toEqual(at("beta", "#go"));
});

test("a saved channel that is no longer in the config is forgotten: the first channel opens", async () => {
  await start(named("beta", "#gone"));
  await connect();
  expect(active()).toEqual(at("alpha", "#go"));
});

test("before the focus first moves, nothing is saved: the *status honk starts on is no choice", async () => {
  await start(null);
  expect(active()).toEqual(at("alpha", STATUS_BUFFER));
  expect(m.activeToSave()).toBeNull();
  await connect();
  expect(m.activeToSave()).toEqual(named("alpha", "#go"));
});

test("a saved channel the server refuses (a ban): it shows dimmed, with the reason in it", async () => {
  beta.ban("#rust");
  await start(named("beta", "#rust"));
  await m.connectServer("beta");
  await until(() => dimmed("beta", "#rust"));
  expect(active()).toEqual(at("beta", "#rust"));
  expect(m.activeToSave()).toEqual(named("beta", "#rust"));
});

test("a saved channel past the server's CHANLIMIT: honk stops waiting and shows the first channel", async () => {
  // CHANLIMIT=#:1: honk joins #go, and never sends the JOIN for #rust.
  beta.chanlimit = "#:1";
  await start(named("beta", "#rust"));
  await m.connectServer("beta");
  await until(() => active()?.buffer === "#go");
  expect(active()).toEqual(at("beta", "#go"));
  expect(m.activeToSave()).toEqual(named("beta", "#go"));
});

test("a saved channel the server refuses, with no other channel: it shows dimmed", async () => {
  beta.ban("#rust");
  m = new IrcManager();
  m.restoreActive(named("beta", "#rust"));
  m.addServer(config("beta", beta, { channels: ["#rust"] }));
  await settle();
  expect(m.activeToSave()).toEqual(named("beta", "#rust"));
  await m.connectServer("beta");
  await until(() => dimmed("beta", "#rust"));
  expect(m.activeToSave()).toEqual(named("beta", "#rust"));
});

test("a saved channel the server forwards opens as the channel it forwards to", async () => {
  beta.forward("#rust", "##rust");
  await start(named("beta", "#rust"));
  await m.connectServer("beta");
  await until(() => active()?.buffer === "##rust");
  expect(active()).toEqual(at("beta", "##rust"));
});

test("a buffer you pick before the saved channel joins keeps the focus", async () => {
  await start(named("beta", "#rust"));
  m.setActive("alpha", STATUS_BUFFER);
  expect(m.activeToSave()).toEqual(named("alpha", STATUS_BUFFER));
  await m.connectServer("beta");
  await until(() => joined("beta", "#rust"));
  expect(active()).toEqual(at("alpha", STATUS_BUFFER));
});

test("closing the server of the saved channel stops the wait", async () => {
  await start(named("beta", "#rust"));
  m.closeServer("beta");
  m.addServer(config("beta", beta));
  await m.connectServer("beta");
  await until(() => joined("beta", "#rust"));
  expect(active()?.buffer).not.toBe("#rust");
});

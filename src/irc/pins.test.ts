import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { movedPin, type Pin, renamedPin, restoredPins, withPin } from "./pins.ts";
import type { NamedBuffer, ServerConfig } from "../types.ts";
import { at, bufferNames, key } from "../testFixtures.ts";
import { findBuffer } from "./buffers.ts";

/** Pinned buffers (#268): the Pinned section's list, closing, restarts, and nick changes. */

/** A pin of Buffer `name`, as the manager keeps it. */
const pin = (serverId: string, name: string): Pin => ({ serverId, buffer: key(name), name });
/** A pin as state.json saves it: by name. */
const saved = (serverId: string, buffer: string): NamedBuffer => ({ serverId, buffer });

describe("the list of pins", () => {
  const a = pin("libera", "#rust");
  const b = pin("oftc", "#rust");
  const c = pin("libera", "erin");

  test("a new pin goes to the end, once; *status is never pinned", () => {
    expect(withPin(withPin([a], b), a)).toEqual([a, b]);
    expect(withPin([a], pin("libera", STATUS_BUFFER))).toEqual([a]);
  });

  test("a pin moves one place, and not past either end", () => {
    const all = () => true;
    expect(movedPin([a, b, c], "libera", key("erin"), -1, all)).toEqual([a, c, b]);
    expect(movedPin([a, b, c], "libera", key("#rust"), -1, all)).toEqual([a, b, c]);
    expect(movedPin([a, b, c], "libera", key("erin"), 1, all)).toEqual([a, b, c]);
  });

  test("a move skips a hidden pin, which keeps its place", () => {
    const shown = (p: Pin) => p.serverId !== "oftc";
    expect(movedPin([a, b, c], "libera", key("erin"), -1, shown)).toEqual([c, b, a]);
  });

  test("a renamed DM keeps its place; if the new name is pinned too, that pin stays", () => {
    expect(renamedPin([a, c, b], "libera", key("erin"), key("erin2"), "erin2")).toEqual([a, pin("libera", "erin2"), b]);
    expect(renamedPin([a, c], "libera", key("#rust"), key("erin"), "erin")).toEqual([c]);
  });

  test("saved pins load once each, in their order, without *status", () => {
    expect(restoredPins([b, a, b, pin("oftc", STATUS_BUFFER), c].map((p) => saved(p.serverId, p.name)), (p) => key(p.buffer))).toEqual([b, a, c]);
  });
});

let alpha: FakeIrcd;
let beta: FakeIrcd;
let m: IrcManager;

const server = (id: string) => m.getSnapshot().servers.find((s) => s.id === id);
const pins = () => m.getSnapshot().pins;
const texts = (id: string, buffer: string) => findBuffer(server(id), buffer)?.messages.map((x) => x.text) ?? [];
const inChannel = (irc: FakeIrcd, channel: string) => irc.channelList()[channel]?.some((n) => n.endsWith("goose")) === true;
/** Waits for the snapshot, which the manager updates in a microtask. */
const settle = () => Bun.sleep(0);

function config(id: string, irc: FakeIrcd, extra: Partial<ServerConfig> = {}): ServerConfig {
  return { id, name: id, host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#honk"], autoConnect: false, ...extra };
}

/** A new honk with alpha and beta, which starts with the `saved` pins, as at startup. */
async function start(savedPins: NamedBuffer[] = [], extra: Partial<ServerConfig> = {}): Promise<void> {
  m = new IrcManager();
  m.restorePins(savedPins);
  m.addServer(config("alpha", alpha, extra));
  m.addServer(config("beta", beta));
  await m.connectServer("alpha");
  await m.connectServer("beta");
}

/** honk quits and starts again with the pins it saved. */
async function restart(extra: Partial<ServerConfig> = {}): Promise<void> {
  const pinned = m.pinnedBuffers();
  m.disconnectAll();
  await until(() => alpha.clientList().length === 0 && beta.clientList().length === 0);
  await start(pinned, extra);
}

beforeEach(async () => {
  alpha = await FakeIrcd.start({ network: "alpha" });
  beta = await FakeIrcd.start({ network: "beta" });
  await start();
  await until(() => Boolean(findBuffer(server("alpha"), "#honk") && findBuffer(server("beta"), "#honk")));
});

afterEach(async () => {
  m.disconnectAll();
  await alpha.stop();
  await beta.stop();
});

test("/pin moves the channel to the Pinned section; /unpin puts it back", async () => {
  m.setActive("beta", "#honk");
  m.handleInput("/pin");
  await settle();
  expect(pins()).toEqual([pin("beta", "#honk")]);
  m.handleInput("/unpin");
  await settle();
  expect(pins()).toEqual([]);
  // Its group never lost it: the sidebar only hides a pinned buffer there.
  expect(bufferNames(server("beta"))).toEqual([STATUS_BUFFER, "#honk"]);
});

test("/pin in *status, on a pinned buffer, and /unpin on an unpinned one each say why and change nothing", async () => {
  m.setActive("alpha", STATUS_BUFFER);
  m.handleInput("/pin");
  m.setActive("alpha", "#honk");
  m.handleInput("/unpin");
  m.handleInput("/pin");
  m.handleInput("/pin");
  await settle();
  expect(texts("alpha", STATUS_BUFFER).at(-1)).toBe("*status cannot be pinned.");
  expect(texts("alpha", "#honk").slice(-2)).toEqual(["#honk is not pinned.", "#honk is already pinned."]);
  expect(pins()).toEqual([pin("alpha", "#honk")]);
});

test("a buffer of another server is pinned and unpinned, as the omnibox does", async () => {
  m.setActive("alpha", "#honk");
  expect(m.pin("beta", "#HONK")).toBe(true);
  await settle();
  expect(pins()).toEqual([pin("beta", "#honk")]);
  expect(m.unpin("beta", "#honk")).toBe(true);
  expect(m.pin("beta", STATUS_BUFFER)).toBe(false);
  expect(m.pin("beta", "#nothere")).toBe(false);
  await settle();
  expect(pins()).toEqual([]);
});

test("pins keep the order they were pinned in, and move up and down", async () => {
  m.pin("beta", "#honk");
  m.pin("alpha", "#honk");
  m.openDm("alpha", "erin");
  m.pin("alpha", "erin");
  await settle();
  expect(pins()).toEqual([pin("beta", "#honk"), pin("alpha", "#honk"), pin("alpha", "erin")]);
  m.movePin("alpha", "erin", -1);
  m.movePin("beta", "#honk", 1);
  await settle();
  expect(pins()).toEqual([pin("alpha", "erin"), pin("beta", "#honk"), pin("alpha", "#honk")]);
});

test("Alt+Up and Alt+Down walk the Pinned section first, then each server's group", async () => {
  m.pin("beta", "#honk");
  m.setActive("beta", "#honk");
  const walk: string[] = [];
  for (let i = 0; i < 4; i++) {
    m.cycleBuffer(1);
    await settle();
    const a = m.getSnapshot().active!;
    walk.push(`${a.serverId} ${a.buffer}`);
  }
  expect(walk).toEqual(["alpha *status", "alpha #honk", "beta *status", "beta #honk"]);
  m.cycleBuffer(-1);
  await settle();
  expect(m.getSnapshot().active).toEqual(at("beta", STATUS_BUFFER));
});

test("Alt+N selects the Nth pin, on any server; with fewer than N pins it does nothing", async () => {
  m.pin("beta", "#honk");
  m.pin("alpha", "#honk");
  m.setActive("alpha", STATUS_BUFFER);
  m.selectPin(2);
  await settle();
  expect(m.getSnapshot().active).toEqual(at("alpha", "#honk"));
  m.selectPin(1);
  await settle();
  expect(m.getSnapshot().active).toEqual(at("beta", "#honk"));
  m.selectPin(3);
  await settle();
  expect(m.getSnapshot().active).toEqual(at("beta", "#honk"));
});

test("Alt+N counts the pins the sidebar shows: a disconnected server's pin counts, a closed server's does not", async () => {
  m.pin("beta", "#honk");
  m.pin("alpha", "#honk");
  m.disconnectServer("beta");
  await until(() => server("beta")?.status === "disconnected");
  m.selectPin(1);
  await settle();
  expect(m.getSnapshot().active).toEqual(at("beta", "#honk"));
  m.runCommandOn("beta", "/close");
  await settle();
  m.selectPin(1);
  await settle();
  expect(m.getSnapshot().active).toEqual(at("alpha", "#honk"));
});

test("Alt+W does nothing on a pinned buffer", async () => {
  m.pin("alpha", "#honk");
  m.setActive("alpha", "#honk");
  const lines = texts("alpha", "#honk").length;
  m.closeActive();
  expect(m.closeSoftly("alpha", "#honk")).toBe(false);
  await settle();
  expect(findBuffer(server("alpha"), "#honk")).toBeDefined();
  expect(texts("alpha", "#honk").length).toBe(lines);
  expect(pins()).toEqual([pin("alpha", "#honk")]);
});

test("/close closes a pinned buffer and removes its pin; /part leaves a pinned channel and removes its pin", async () => {
  m.openDm("alpha", "erin");
  m.pin("alpha", "erin");
  m.pin("alpha", "#honk");
  m.setActive("alpha", "erin");
  m.handleInput("/close");
  m.setActive("alpha", "#honk");
  const part = alpha.waitFor((l) => l.command === "PART");
  m.handleInput("/part bye");
  expect((await part).params).toEqual(["#honk", "bye"]);
  await settle();
  expect(pins()).toEqual([]);
  expect(m.pinnedBuffers()).toEqual([]);
});

test("a kick keeps the pin, and after /join the channel is back in its place", async () => {
  m.pin("alpha", "#honk");
  m.pin("beta", "#honk");
  alpha.kick("op", "#honk", "goose");
  await until(() => findBuffer(server("alpha"), "#honk")?.kicked === true);
  expect(pins()).toEqual([pin("alpha", "#honk"), pin("beta", "#honk")]);
  m.setActive("alpha", "#honk");
  m.handleInput("/join");
  await until(() => findBuffer(server("alpha"), "#honk")?.kicked === false);
  expect(pins()).toEqual([pin("alpha", "#honk"), pin("beta", "#honk")]);
});

test("a pinned DM keeps its pin and place across a nick change", async () => {
  m.openDm("alpha", "bob");
  m.pin("alpha", "bob");
  m.pin("alpha", "#honk");
  alpha.sendRaw(":bob!b@fake.host NICK bobby");
  await until(() => Boolean(findBuffer(server("alpha"), "bobby")));
  expect(pins()).toEqual([pin("alpha", "bobby"), pin("alpha", "#honk")]);
});

test("a pin of a disconnected server stays in its place", async () => {
  m.pin("beta", "#honk");
  m.pin("alpha", "#honk");
  m.disconnectServer("beta");
  await until(() => server("beta")?.status === "disconnected");
  expect(pins()).toEqual([pin("beta", "#honk"), pin("alpha", "#honk")]);
  m.setActive("beta", "#honk");
  await settle();
  expect(m.getSnapshot().active).toEqual(at("beta", "#honk"));
});

test("a pin of a closed server is hidden, still saved, and back in its place when the server reopens", async () => {
  m.pin("beta", "#honk");
  m.pin("alpha", "#honk");
  m.runCommandOn("beta", "/close");
  await settle();
  expect(pins()).toEqual([pin("alpha", "#honk")]);
  expect(m.pinnedBuffers()).toEqual([saved("beta", "#honk"), saved("alpha", "#honk")]);
  m.handleInput(`/connect 127.0.0.1 ${beta.port}`);
  await until(() => inChannel(beta, "#honk"));
  await settle();
  expect(pins()).toEqual([pin("beta", "#honk"), pin("alpha", "#honk")]);
});

test("a pinned DM keeps the case its nick came back with when its server is closed (review)", async () => {
  m.openDm("beta", "dave");
  m.pin("beta", "dave");
  beta.sendRaw(":Dave!d@h PRIVMSG goose :hi");
  await until(() => findBuffer(server("beta"), "dave")?.name === "Dave");
  m.runCommandOn("beta", "/close");
  await settle();
  expect(m.pinnedBuffers()).toEqual([saved("beta", "Dave")]);
});

test("a new server that takes a closed server's id does not get its pins", async () => {
  m.pin("beta", "#honk");
  m.runCommandOn("beta", "/close");
  await settle();
  m.addServer(config("beta", alpha, { channels: [] }));
  await settle();
  expect(m.pinnedBuffers()).toEqual([]);
  expect(findBuffer(server("beta"), "#honk")).toBeUndefined();
});

describe("after a restart", () => {
  test("pins come back in their order, a pinned channel missing from the config is joined, and a pinned DM reopens", async () => {
    m.handleInput("/join #rust");
    await until(() => Boolean(findBuffer(server("alpha"), "#rust")));
    m.openDm("beta", "erin");
    m.pin("beta", "erin");
    m.pin("alpha", "#rust");
    m.pin("alpha", "#honk");
    await restart();
    expect(m.getSnapshot().pins).toEqual([pin("beta", "erin"), pin("alpha", "#rust"), pin("alpha", "#honk")]);
    await until(() => inChannel(alpha, "#rust") && inChannel(alpha, "#honk"));
    expect(findBuffer(server("beta"), "erin")?.kind).toBe("dm");
  });

  test("behind a Bouncer that restored channels, a pinned channel is not joined", async () => {
    m.handleInput("/join #rust");
    await until(() => Boolean(findBuffer(server("alpha"), "#rust")));
    m.pin("alpha", "#rust");
    alpha.bouncerNetId = "1";
    alpha.replayChannels = ["#honk"];
    await restart({ channels: [] });
    await until(() => texts("alpha", STATUS_BUFFER).includes("Rejoined #honk (restored by the bouncer)."));
    await alpha.synced();
    expect(inChannel(alpha, "#rust")).toBe(false);
    // The pin stays: the Bouncer owns the list of channels, not of pins.
    expect(m.getSnapshot().pins).toEqual([pin("alpha", "#rust")]);
  });
});

test("with the sidebar hiding read Buffers, Alt+Down skips them and walks to the next one it shows", async () => {
  m.openDm("alpha", "erin");
  m.setActive("alpha", "#honk");
  await settle();
  m.setSidebarHideRead(true);
  // Nothing unread yet: alpha's #honk is the only Buffer shown, so Alt+Down stays on it.
  m.cycleBuffer(1);
  await settle();
  expect(m.getSnapshot().active).toEqual(at("alpha", "#honk"));
  // A new line shows beta's #honk again, and Alt+Down goes there past erin and the *status rows.
  beta.sendRaw(":bob!b@h PRIVMSG #honk :hello");
  await until(() => (findBuffer(server("beta"), "#honk")?.unread ?? 0) > 0);
  m.cycleBuffer(1);
  await settle();
  expect(m.getSnapshot().active).toEqual(at("beta", "#honk"));
});

test("with the sidebar hiding read Buffers, closing the one on screen goes to a neighbor it shows", async () => {
  m.setSidebarHideRead(true);
  m.openDm("alpha", "erin");
  beta.sendRaw(":bob!b@h PRIVMSG #honk :hello");
  await until(() => (findBuffer(server("beta"), "#honk")?.unread ?? 0) > 0);
  m.setActive("alpha", "erin");
  // alpha's #honk, above erin, is read and hidden: the next one shown is beta's #honk.
  m.closeActive();
  await settle();
  expect(m.getSnapshot().active).toEqual(at("beta", "#honk"));
});

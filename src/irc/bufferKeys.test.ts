/**
 * A Buffer's key is its name folded with the server's casemapping (#730): a change of
 * case keeps the key, and the keys follow the casemapping that 005 settles.
 */
import { afterEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { FAST_RECONNECT, until } from "../../dev/fakeircd/testing.ts";
import { bufferNames } from "../testFixtures.ts";
import type { NamedBuffer } from "../types.ts";
import { findBuffer } from "./buffers.ts";
import { IrcManager } from "./manager.ts";

let irc: FakeIrcd;
let m: IrcManager;

const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
const texts = (name: string) => findBuffer(server(), name)?.messages.map((x) => x.text) ?? [];
/** The names of the pinned Buffers, as the sidebar shows them. */
const pinned = () => m.getSnapshot().pins.map((pin) => findBuffer(server(), pin.buffer)?.name);

/** A honk with the `saved` pins, connected to a fakeircd (ascii, its default) in #honk. */
async function start(saved: NamedBuffer[] = [], channels = ["#honk"]): Promise<void> {
  irc = await FakeIrcd.start();
  m = new IrcManager({ protocol: FAST_RECONNECT });
  m.restorePins(saved);
  m.addServer({
    id: "alpha",
    name: "alpha",
    host: "127.0.0.1",
    port: irc.port,
    tls: false,
    nick: "goose",
    channels,
    autoConnect: false,
  });
  await m.connectServer("alpha");
  await until(() => channels.every((c) => irc.channelList()[c]?.includes("goose")));
}

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

test("a DM whose nick comes back with another case keeps its place on screen and its pin", async () => {
  await start();
  m.openDm("alpha", "dave");
  m.pin("alpha", "dave");
  await until(() => m.getSnapshot().pins.length === 1);
  const shown = m.getSnapshot().active;
  irc.sendRaw(":Dave!d@h PRIVMSG goose :hi");
  await until(() => findBuffer(server(), "dave")?.name === "Dave");
  // The input keeps its draft under the active Buffer's key: it is the same one.
  expect(m.getSnapshot().active).toEqual(shown);
  expect(pinned()).toEqual(["Dave"]);
  expect(bufferNames(server()).filter((name) => name.toLowerCase() === "dave")).toEqual(["Dave"]);
  expect(texts("Dave")).toContain("hi");
});

test("on an ascii server, #[x] and #{x} stay two channels across a reconnect", async () => {
  await start([], ["#[x]", "#{x}"]);
  irc.say("alice", "#[x]", "square");
  irc.say("alice", "#{x}", "curly");
  await until(() => texts("#{x}").includes("curly"));
  // Each connection starts at rfc1459, where the two names are one, until 005 says ascii.
  irc.drop();
  await until(() => server().status !== "connected");
  await until(() => server().status === "connected", 5000);
  irc.say("alice", "#{x}", "curly again");
  await until(() => texts("#{x}").includes("curly again"));
  expect(texts("#[x]")).toContain("square");
  expect(texts("#[x]")).not.toContain("curly");
  expect(texts("#{x}")).not.toContain("square");
});

test("a pin restored before 005 takes the server's casemapping, and is saved by its name", async () => {
  // Before 005, under rfc1459, "erin[m]" and "erin{m}" are one nick. On this ascii
  // server they are two.
  await start([{ serverId: "alpha", buffer: "erin[m]" }]);
  irc.sendRaw(":erin[m]!e@h PRIVMSG goose :square");
  irc.sendRaw(":erin{m}!e@h PRIVMSG goose :curly");
  await until(() => texts("erin{m}").includes("curly"));
  expect(texts("erin[m]")).toEqual(["square"]);
  expect(texts("erin{m}")).toEqual(["curly"]);
  expect(pinned()).toEqual(["erin[m]"]);
  expect(m.pinnedBuffers()).toEqual([{ serverId: "alpha", buffer: "erin[m]" }]);
});

test("a pinned #Rust comes back after a restart as #Rust, pinned once", async () => {
  await start([{ serverId: "alpha", buffer: "#Rust" }]);
  expect(pinned()).toEqual(["#Rust"]);
  expect(bufferNames(server())).toContain("#Rust");
  expect(m.pinnedBuffers()).toEqual([{ serverId: "alpha", buffer: "#Rust" }]);
});

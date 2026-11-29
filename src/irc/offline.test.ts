import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";

/** The offline times a Server keeps, which the chat pane draws as markers (#248). */

let irc: FakeIrcd;
let m: IrcManager;

const server = (id = "alpha") => m.getSnapshot().servers.find((s) => s.id === id)!;
const connected = () => server().status === "connected";
const inHonk = () => irc.channelList()["#honk"]?.some((n) => n === "goose") === true;

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "alpha" });
  m = new IrcManager();
  m.addServer({
    id: "alpha",
    name: "alpha",
    host: "127.0.0.1",
    port: irc.port,
    tls: false,
    nick: "goose",
    channels: ["#honk"],
    autoConnect: false,
  });
  await m.connectServer("alpha");
  await until(() => connected() && inHonk() && Boolean(server().buffers["#honk"]));
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

test("a lost connection starts an offline time, and the reconnect ends it", async () => {
  const before = Date.now();
  irc.drop();
  await until(() => server().status === "reconnecting");
  const [open] = server().offline ?? [];
  expect(open?.to).toBeUndefined();
  expect(open?.manual).toBeFalsy();
  expect(open!.from.getTime()).toBeGreaterThanOrEqual(before);

  await m.connectServer("alpha");
  await until(() => connected());
  const [closed, ...rest] = server().offline ?? [];
  expect(rest).toEqual([]);
  expect(closed!.from).toEqual(open!.from);
  expect(closed!.to!.getTime()).toBeGreaterThanOrEqual(open!.from.getTime());
});

test("/disconnect starts an offline time that waits for /connect, and /connect ends it", async () => {
  m.disconnectServer("alpha");
  await Bun.sleep(0); // The snapshot updates in a microtask.
  expect(server().offline).toEqual([{ from: expect.any(Date), manual: true, after: expect.any(Object) }]);

  await m.connectServer("alpha");
  await until(() => connected());
  expect(server().offline).toEqual([{ from: expect.any(Date), to: expect.any(Date), after: expect.any(Object) }]);
});

test("/disconnect while honk tries again keeps the same offline time, now waiting for /connect", async () => {
  irc.drop();
  await until(() => server().status === "reconnecting");
  const { from, after } = server().offline![0]!;
  m.disconnectServer("alpha");
  await Bun.sleep(0); // The snapshot updates in a microtask.
  expect(server().offline).toEqual([{ from, manual: true, after }]);
});

test("channels and DMs get no text lines about the drop; the status buffer keeps them", async () => {
  irc.say("alice", "goose", "hi");
  await until(() => Boolean(server().buffers.alice));
  irc.drop();
  await until(() => server().status === "reconnecting");
  await m.connectServer("alpha");
  await until(() => connected() && inHonk());
  const systemLines = (name: string) =>
    server().buffers[name]!.messages.filter((x) => x.kind === "system").map((x) => x.text);
  expect(systemLines("alice")).toEqual([]);
  expect(systemLines("#honk").filter((t) => /connection lost|reconnect/i.test(t))).toEqual([]);
  expect(server().buffers["*status"]!.messages.map((x) => x.text)).toContain("Connection lost.");
});

test("an offline time belongs to its own Server only", async () => {
  m.addServer({ id: "beta", name: "beta", host: "127.0.0.1", port: irc.port, tls: false, nick: "gander", autoConnect: false });
  await m.connectServer("beta");
  await until(() => server("beta").status === "connected");
  m.disconnectServer("alpha");
  await Bun.sleep(0);
  expect(server("alpha").offline).toHaveLength(1);
  expect(server("beta").offline).toBeUndefined();
});

test("an offline time remembers the last Line of each channel and DM, not of the status buffer", async () => {
  irc.say("alice", "goose", "hi");
  irc.say("bob", "#honk", "last words");
  await until(() => server().buffers["#honk"]!.messages.some((x) => x.text === "last words"));
  await until(() => Boolean(server().buffers.alice));
  const lastId = (name: string) => server().buffers[name]!.messages.at(-1)!.id;
  const expected = { "#honk": lastId("#honk"), alice: lastId("alice") };
  irc.drop();
  await until(() => server().status === "reconnecting");
  expect(server().offline![0]!.after).toEqual(expected);
});

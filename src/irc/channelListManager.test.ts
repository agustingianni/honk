import { afterEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { type ChannelListStore, memoryChannelListStore } from "./channelListStore.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { findBuffer } from "./buffers.ts";

let irc: FakeIrcd;
let manager: IrcManager;

afterEach(async () => {
  manager?.disconnectAll();
  await irc?.stop();
});

/** honk with server "alpha", not connected yet. */
function withAlpha(port: number, channelListStore?: ChannelListStore): IrcManager {
  const m = new IrcManager({ channelListStore });
  m.addServer({
    id: "alpha",
    name: "alpha",
    host: "127.0.0.1",
    port,
    tls: false,
    nick: "goose",
    channels: [],
    autoConnect: false,
  });
  return m;
}

/** honk connected to a FakeIrcd as goose, on server "alpha". */
async function connected(channelListStore?: ChannelListStore): Promise<IrcManager> {
  irc = await FakeIrcd.start({ network: "alpha" });
  manager = withAlpha(irc.port, channelListStore);
  await manager.connectServer("alpha");
  await until(() => manager.getSnapshot().servers[0]?.status === "connected");
  return manager;
}

/** Server alpha's Channel list, as the snapshot shows it. */
const listOf = (m: IrcManager) => m.getSnapshot().servers[0]?.channelList;

const statusTexts = () =>
  findBuffer(manager.getSnapshot().servers[0]!, STATUS_BUFFER)!.messages.map((m) => m.text);

test("requestChannelList fills the list from LIST, and no reply shows as a Line", async () => {
  const m = await connected();
  irc.addChannels(300);
  irc.setTopic("#rust", "Rust talk");
  m.requestChannelList("alpha");
  await until(() => listOf(m)?.state === "idle");
  const list = listOf(m)!;
  expect(list.channels).toHaveLength(301);
  expect(list.channels).toContainEqual({ name: "#rust", users: 3, topic: "Rust talk" });
  expect(statusTexts().join("\n")).not.toMatch(/#chan|#rust|End of \/LIST/);
});

test("a 263 makes the list retry, and says so", async () => {
  const m = await connected();
  irc.failList("refuse");
  m.requestChannelList("alpha");
  await until(() => listOf(m)?.state === "retrying");
  expect(listOf(m)?.note).toBe("The server is busy. Trying again in 12 s.");
  expect(statusTexts().join("\n")).not.toContain("rate-limited");
});

test("a server NOTICE about LIST becomes the note, and not a Line", async () => {
  const m = await connected();
  irc.failList("notice");
  m.requestChannelList("alpha");
  await until(() => listOf(m)?.state === "failed");
  expect(listOf(m)?.note).toBe("You must wait 1m0s after connecting before you can use /LIST.");
  expect(statusTexts().join("\n")).not.toContain("wait 1m0s");
});

test("includeSmall sends LIST >0, since fakeircd has ELIST=U", async () => {
  const m = await connected();
  expect(m.getSnapshot().servers[0]?.canListSmall).toBe(true);
  m.requestChannelList("alpha", { includeSmall: true });
  await until(() => irc.received.some((l) => l.command === "LIST"));
  expect(irc.received.find((l) => l.command === "LIST")?.params).toEqual([">0"]);
});

test("a dropped connection during LIST fails it", async () => {
  const m = await connected();
  irc.failList("stall");
  irc.addChannels(10);
  m.requestChannelList("alpha");
  await until(() => listOf(m)?.received === 5);
  irc.drop();
  await until(() => listOf(m)?.state === "failed");
  expect(listOf(m)?.note).toBe("The connection dropped before the list was complete.");
});

test("a LIST on its way when you close the server is over: after /connect, the picker asks again", async () => {
  const m = await connected();
  irc.failList("stall");
  irc.addChannels(10);
  m.requestChannelList("alpha");
  await until(() => listOf(m)?.received === 5);
  m.closeServer("alpha");
  // The same server, brought back in this run (see reopenServer).
  const first = irc.received.find((l) => l.command === "NICK")!.client;
  const registered = irc.waitFor((l) => l.command === "USER" && l.client !== first);
  m.handleInput(`/connect -notls 127.0.0.1 ${irc.port}`);
  await registered;
  await until(() => m.getSnapshot().servers[0]?.status === "connected");
  m.requestChannelList("alpha");
  await until(() => listOf(m)?.state === "idle");
  expect(listOf(m)?.channels).toHaveLength(10);
  expect(irc.received.filter((l) => l.command === "LIST")).toHaveLength(2);
});

test("the next run shows the list at once, before it connects, from the store", async () => {
  const store = memoryChannelListStore();
  const m = await connected(store);
  irc.setTopic("#rust", "Rust talk");
  m.requestChannelList("alpha");
  await until(() => listOf(m)?.state === "idle");
  m.disconnectAll();

  const next = withAlpha(irc.port, store);
  try {
    expect(listOf(next)).toBeUndefined();
    next.requestChannelList("alpha", { ifStale: true });
    await until(() => listOf(next) !== undefined);
    expect(listOf(next)?.channels).toContainEqual({ name: "#rust", users: 3, topic: "Rust talk" });
  } finally {
    next.disconnectAll();
  }
});

test("ifMissing reads the saved list and returns it, and sends no LIST", async () => {
  const store = memoryChannelListStore();
  const rust = { name: "#rust", users: 1051, topic: "Rust language" };
  store.save("alpha", { savedAt: Date.now(), includeSmall: false, channels: [rust] });
  const m = await connected(store);
  const list = m.requestChannelList("alpha", { ifMissing: true });
  expect(list?.channels).toEqual([rust]);
  expect(list?.state).toBe("idle");
  await irc.synced();
  expect(lists()).toBe(0);
});

const lists = () => irc.received.filter((line) => line.command === "LIST").length;

test("ifMissing sends one LIST when there is no list at all", async () => {
  const m = await connected();
  irc.setTopic("#rust", "Rust talk");
  expect(m.requestChannelList("alpha", { ifMissing: true })?.state).toBe("loading");
  await until(() => listOf(m)?.state === "idle" && listOf(m)!.channels.length > 0);
  const list = m.requestChannelList("alpha", { ifMissing: true });
  expect(list?.channels).toContainEqual({ name: "#rust", users: 3, topic: "Rust talk" });
  expect(lists()).toBe(1);
});

test("ifMissing asks again after a LIST that failed", async () => {
  const m = await connected();
  irc.setTopic("#rust", "Rust talk");
  irc.failList("notice");
  m.requestChannelList("alpha", { ifMissing: true });
  await until(() => listOf(m)?.state === "failed");
  expect(m.requestChannelList("alpha", { ifMissing: true })?.state).toBe("loading");
  await until(() => listOf(m)?.state === "idle" && listOf(m)!.channels.length > 0);
  expect(lists()).toBe(2);
});

test("ifMissing sends no LIST while disconnected", () => {
  const m = withAlpha(1);
  try {
    expect(m.requestChannelList("alpha", { ifMissing: true })).toBeUndefined();
    expect(listOf(m)).toBeUndefined();
  } finally {
    m.disconnectAll();
  }
});

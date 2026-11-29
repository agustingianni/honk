import { afterEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";

let irc: FakeIrcd;
let manager: IrcManager;

afterEach(async () => {
  manager?.disconnectAll();
  await irc?.stop();
});

/** honk connected to a FakeIrcd as goose, on server "alpha". */
async function connected(): Promise<IrcManager> {
  irc = await FakeIrcd.start({ network: "alpha" });
  manager = new IrcManager();
  manager.addServer({
    id: "alpha",
    name: "alpha",
    host: "127.0.0.1",
    port: irc.port,
    tls: false,
    nick: "goose",
    channels: [],
    autoConnect: false,
  });
  await manager.connectServer("alpha");
  await until(() => manager.getSnapshot().servers[0]?.status === "connected");
  return manager;
}

const statusTexts = () =>
  manager.getSnapshot().servers[0]!.buffers[STATUS_BUFFER]!.messages.map((m) => m.text);

test("requestChannelList fills the list from LIST, and no reply shows as a Line", async () => {
  const m = await connected();
  irc.addChannels(300);
  irc.setTopic("#rust", "Rust talk");
  m.requestChannelList("alpha");
  await until(() => m.channelList("alpha")?.state === "idle");
  const list = m.channelList("alpha")!;
  expect(list.channels).toHaveLength(301);
  expect(list.channels).toContainEqual({ name: "#rust", users: 3, topic: "Rust talk" });
  expect(statusTexts().join("\n")).not.toMatch(/#chan|#rust|End of \/LIST/);
});

test("a 263 makes the list retry, and says so", async () => {
  const m = await connected();
  irc.failList("refuse");
  m.requestChannelList("alpha");
  await until(() => m.channelList("alpha")?.state === "retrying");
  expect(m.channelList("alpha")?.note).toBe("The server is busy. Trying again in 12 s.");
  expect(statusTexts().join("\n")).not.toContain("rate-limited");
});

test("a server NOTICE about LIST becomes the note", async () => {
  const m = await connected();
  irc.failList("notice");
  m.requestChannelList("alpha");
  await until(() => m.channelList("alpha")?.state === "failed");
  expect(m.channelList("alpha")?.note).toBe("You must wait 1m0s after connecting before you can use /LIST.");
});

test("includeSmall sends LIST >0, since fakeircd has ELIST=U", async () => {
  const m = await connected();
  expect(m.canListSmallChannels("alpha")).toBe(true);
  m.requestChannelList("alpha", { includeSmall: true });
  await until(() => irc.received.some((l) => l.command === "LIST"));
  expect(irc.received.find((l) => l.command === "LIST")?.params).toEqual([">0"]);
});

test("a dropped connection during LIST fails it", async () => {
  const m = await connected();
  irc.failList("stall");
  irc.addChannels(10);
  m.requestChannelList("alpha");
  await until(() => m.channelList("alpha")?.received === 5);
  irc.drop();
  await until(() => m.channelList("alpha")?.state === "failed");
  expect(m.channelList("alpha")?.note).toBe("The connection dropped before the list was complete.");
});

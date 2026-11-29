import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";

/** Closing a channel or DM: /close, /part and Alt+W all end in IrcManager.close. */

let irc: FakeIrcd;
let m: IrcManager;

const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
const open = () => server().bufferOrder;
const active = () => m.getSnapshot().active?.buffer;
const texts = () => Object.values(server().buffers).flatMap((b) => b.messages.map((x) => x.text));
const inChannel = (channel: string) => irc.channelList()[channel]?.some((n) => n.endsWith("goose")) === true;
const connected = () => server().status === "connected";
/** Runs a typed line and waits for the snapshot, which the manager updates in a microtask. */
async function type(line: string): Promise<void> {
  m.handleInput(line);
  await Bun.sleep(0);
}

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
    channels: ["#honk", "#rust"],
    autoConnect: false,
  });
  await m.connectServer("alpha");
  await until(() => inChannel("#honk") && inChannel("#rust") && Boolean(server().buffers["#rust"]));
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

/** Disconnects, connects again, and waits until honk is back in `channel`. */
async function reconnectUntilIn(channel: string): Promise<void> {
  m.disconnectServer("alpha");
  await until(() => !inChannel(channel));
  await m.connectServer("alpha");
  await until(() => connected() && inChannel(channel));
}

test("/close in a channel closes it at once, sends PART, and shows the buffer above it", async () => {
  m.setActive("alpha", "#rust");
  const part = irc.waitFor((l) => l.command === "PART");
  await type("/close");
  expect(open()).toEqual([STATUS_BUFFER, "#honk"]);
  expect(active()).toBe("#honk");
  expect((await part).params).toEqual(["#rust"]);
});

test("lines for a closed channel open nothing until the PART is answered", async () => {
  // The server holds our PART, so alice's line comes while #rust is leaving.
  irc.ignorePart("#rust");
  m.setActive("alpha", "#rust");
  await type("/close");
  irc.say("alice", "#rust", "one more thing");
  irc.say("alice", "#honk", "after");
  await until(() => texts().includes("after"));
  expect(open()).toEqual([STATUS_BUFFER, "#honk"]);
});

test("a 442 for a channel you closed shows nothing, and ends its leaving", async () => {
  irc.ignorePart("#rust");
  m.setActive("alpha", "#rust");
  await type("/close");
  irc.sendRaw(":fake.irc 442 goose #rust :You're not on that channel");
  irc.say("alice", "#honk", "after");
  await until(() => texts().includes("after"));
  expect(texts().some((t) => t.includes("not in #rust"))).toBe(false);
  // No longer leaving: a line for #rust opens it again.
  irc.say("alice", "#rust", "hello?");
  await until(() => open().includes("#rust"));
});

test("a lost connection ends the leaving of a closed channel, and the reconnect does not rejoin it", async () => {
  irc.ignorePart("#rust");
  m.setActive("alpha", "#rust");
  await type("/close");
  irc.drop();
  await until(() => server().status === "reconnecting");
  await m.connectServer("alpha");
  await until(() => connected() && inChannel("#honk"));
  expect(open()).toEqual([STATUS_BUFFER, "#honk"]);
  // The PART will never be answered now: a JOIN the server makes for you opens #rust.
  irc.sendRaw(":goose!u@h JOIN #rust");
  await until(() => open().includes("#rust"));
});

test("/part with a reason sends it, and the channel closes at once", async () => {
  m.setActive("alpha", "#rust");
  const part = irc.waitFor((l) => l.command === "PART");
  await type("/part going to sleep");
  expect(open()).toEqual([STATUS_BUFFER, "#honk"]);
  expect((await part).params).toEqual(["#rust", "going to sleep"]);
});

test("a channel from the config that you closed is not joined again after a reconnect", async () => {
  await type("/close #rust");
  await until(() => !inChannel("#rust"));
  await reconnectUntilIn("#honk");
  expect(inChannel("#rust")).toBe(false);
  expect(open()).toEqual([STATUS_BUFFER, "#honk"]);
});

test("/part works while disconnected: the channel closes and the reconnect does not rejoin it", async () => {
  m.disconnectServer("alpha");
  await until(() => !inChannel("#rust"));
  m.setActive("alpha", "#rust");
  await type("/part");
  expect(open()).toEqual([STATUS_BUFFER, "#honk"]);
  await m.connectServer("alpha");
  await until(() => connected() && inChannel("#honk"));
  expect(inChannel("#rust")).toBe(false);
});

test("a channel joined with /join is not closed by the reconnect", async () => {
  await type("/join #go");
  await until(() => Boolean(server().buffers["#go"]));
  await type("/close #go");
  await until(() => !inChannel("#go"));
  await type("/join #go");
  await until(() => inChannel("#go") && Boolean(server().buffers["#go"]));
  await reconnectUntilIn("#go");
  expect(open()).toContain("#go");
});

test("/close #nothere says there is no such buffer and sends nothing", async () => {
  m.setActive("alpha", "#honk");
  await type("/close #nothere");
  expect(texts()).toContain("No buffer named #nothere on alpha.");
  expect(open()).toEqual([STATUS_BUFFER, "#honk", "#rust"]);
});

test("/close in *status says to use it inside a channel or DM", async () => {
  m.setActive("alpha", STATUS_BUFFER);
  await type("/close");
  expect(texts()).toContain("Use /close inside a channel or DM.");
});

test("/close in a DM closes it without sending anything, and a new line from that person opens it again", async () => {
  await type("/query erin");
  await until(() => active() === "erin");
  const before = irc.channelList();
  await type("/close");
  expect(open()).toEqual([STATUS_BUFFER, "#honk", "#rust"]);
  expect(active()).toBe("#rust");
  expect(irc.channelList()).toEqual(before);
  irc.say("erin", "goose", "are you there?");
  await until(() => open().includes("erin"));
});

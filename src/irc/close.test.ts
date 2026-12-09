import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { bufferNames, key } from "../testFixtures.ts";
import { findBuffer } from "./buffers.ts";

/** Closing a channel or DM: /close, /part and Alt+W all end in IrcManager.close. */

let irc: FakeIrcd;
let m: IrcManager;
/** A short MARK_READ_DELAY_MS, so a test can wait out the read timer. */
const READ_DELAY_MS = 50;

const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
const open = () => bufferNames(server());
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
  m = new IrcManager({ markReadDelayMs: READ_DELAY_MS });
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
  await until(() => inChannel("#honk") && inChannel("#rust") && Boolean(findBuffer(server(), "#rust")));
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

/** Closes #rust, on screen, while the server holds its PART: #rust stays parting. */
async function closeRustUnanswered(): Promise<void> {
  irc.ignorePart("#rust");
  m.setActive("alpha", "#rust");
  await type("/close");
}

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
  expect(active()).toBe(key("#honk"));
  expect((await part).params).toEqual(["#rust"]);
});

test("lines for a closed channel open nothing while its PART is on the way", async () => {
  await closeRustUnanswered();
  irc.say("alice", "#rust", "one more thing");
  irc.say("alice", "#honk", "after");
  await until(() => texts().includes("after"));
  expect(open()).toEqual([STATUS_BUFFER, "#honk"]);
});

describe("an answer to the PART of a channel you closed shows nothing, and ends its parting", () => {
  test.each([
    ["442", "You're not on that channel"],
    ["403", "No such channel"],
  ])("%s", async (numeric, text) => {
    await closeRustUnanswered();
    irc.sendRaw(`:fake.irc ${numeric} goose #rust :${text}`);
    // No longer parting: a JOIN the server makes for you opens #rust again.
    irc.sendRaw(":goose!u@h JOIN #rust");
    await until(() => open().includes("#rust"));
    expect(texts().filter((t) => /not in #rust|no such channel/i.test(t))).toEqual([]);
  });
});

test("a lost connection ends the parting of a closed channel, and the reconnect does not rejoin it", async () => {
  await closeRustUnanswered();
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
  await until(() => Boolean(findBuffer(server(), "#go")));
  await type("/close #go");
  await until(() => !inChannel("#go"));
  await type("/join #go");
  await until(() => inChannel("#go") && Boolean(findBuffer(server(), "#go")));
  await reconnectUntilIn("#go");
  expect(open()).toContain("#go");
});

test("the buffer you land on after a close is read: its badge goes", async () => {
  m.setFocused(true);
  m.setActive("alpha", "#rust");
  irc.say("alice", "#honk", "while you were in #rust");
  await until(() => findBuffer(server(), "#honk")!.unread === 1);
  // Read #rust past the read delay, so no read timer is left waiting.
  await Bun.sleep(READ_DELAY_MS * 2);
  m.noteInput();
  await type("/close");
  expect(active()).toBe(key("#honk"));
  await until(() => findBuffer(server(), "#honk")!.unread === 0);
});

// A reconnect of the same Session rejoins what it is in anyway; `left` matters for a
// new Session (a /connect with another nick), whose autojoin skips the channels in it.
test("a closed channel that the server joins you to again is rejoined after a reconnect", async () => {
  await type("/close #rust");
  await until(() => !inChannel("#rust"));
  // As SAJOIN, or another client of yours on a Bouncer, would.
  irc.sendRaw(":goose!u@h JOIN #rust");
  await until(() => open().includes("#rust"));
  m.disconnectServer("alpha");
  await m.connectServer("alpha");
  await until(() => connected() && inChannel("#rust"));
});

test("/msg to a channel you are parting shows your line", async () => {
  irc.ignorePart("#rust");
  m.setActive("alpha", "#honk");
  await type("/close #rust");
  await type("/msg #rust one more thing");
  await until(() => texts().includes("one more thing"));
});

test("/close #nothere says there is no such buffer and sends nothing", async () => {
  m.setActive("alpha", "#honk");
  await type("/close #nothere");
  expect(texts()).toContain("No buffer named #nothere on alpha.");
  expect(open()).toEqual([STATUS_BUFFER, "#honk", "#rust"]);
});

test("/close in a DM closes it without sending anything, and a new line from that person opens it again", async () => {
  await type("/query erin");
  await until(() => active() === "erin");
  const before = irc.channelList();
  await type("/close");
  expect(open()).toEqual([STATUS_BUFFER, "#honk", "#rust"]);
  expect(active()).toBe(key("#rust"));
  expect(irc.channelList()).toEqual(before);
  irc.say("erin", "goose", "are you there?");
  await until(() => open().includes("erin"));
});

test("a channel closed while a Bouncer kept you in it is parted when the Bouncer replays it", async () => {
  m.disconnectServer("alpha");
  await until(() => !inChannel("#rust"));
  m.handleInput("/close #rust");
  // soju stayed in #rust, and replays its JOIN after the MOTD.
  irc.bouncerNetId = "1";
  irc.replayChannels = ["#honk", "#rust"];
  const part = irc.waitFor((l) => l.command === "PART");
  await m.connectServer("alpha");
  expect((await part).params).toEqual(["#rust"]);
  await until(() => connected() && open().includes("#honk"));
  expect(open()).toEqual([STATUS_BUFFER, "#honk"]);
});

test("the topic of a channel you are not in shows where you are, and opens no buffer", async () => {
  irc.setTopic("#other", "Rust news");
  m.setActive("alpha", "#honk");
  await type("/raw TOPIC #other");
  await until(() => texts().includes("Topic of #other: Rust news"));
  expect(open()).toEqual([STATUS_BUFFER, "#honk", "#rust"]);
  expect(findBuffer(server(), "#honk")?.messages.map((x) => x.text)).toContain("Topic of #other: Rust news");
});

test("a JOIN that comes before the PART is answered does not undo the close", async () => {
  await closeRustUnanswered();
  // The JOIN of a /join sent just before the close.
  irc.sendRaw(":goose!u@h JOIN #rust");
  irc.sendRaw(":fake.irc 332 goose #rust :Rust talk");
  irc.say("alice", "#honk", "after the join");
  await until(() => texts().includes("after the join"));
  expect(open()).toEqual([STATUS_BUFFER, "#honk"]);
  // Its topic, which follows the JOIN, shows nowhere either.
  expect(texts().filter((t) => t.includes("Rust talk"))).toEqual([]);
  await reconnectUntilIn("#honk");
  expect(inChannel("#rust")).toBe(false);
});

test("/join of a channel whose PART is never answered opens it again", async () => {
  await closeRustUnanswered();
  const join = irc.waitFor((l) => l.command === "JOIN");
  await type("/join #rust");
  await join;
  // fakeircd still has us in #rust, so it sends no echo: send the one a server would.
  irc.sendRaw(":goose!u@h JOIN #rust");
  await until(() => open().includes("#rust") && Boolean(findBuffer(server(), "#rust")?.messages.some((x) => x.isSelf)));
  irc.say("alice", "#rust", "welcome back");
  await until(() => texts().includes("welcome back"));
});

test("closing a channel you never joined (a /msg #x buffer) sends no PART", async () => {
  await type("/msg #x hello");
  await until(() => open().includes("#x"));
  await type("/close #x");
  const marker = irc.waitFor((l) => l.command === "PRIVMSG" && l.params[1] === "marker");
  await type("/msg #honk marker");
  await marker;
  expect(irc.received.filter((l) => l.command === "PART")).toEqual([]);
  expect(open()).toEqual([STATUS_BUFFER, "#honk", "#rust"]);
});

test("closing a channel whose rejoin was refused still sends PART", async () => {
  irc.ban("#rust");
  await reconnectUntilIn("#honk");
  // The rejoin of #rust got 474: honk is not in it, but the JOIN was sent.
  expect(inChannel("#rust")).toBe(false);
  const part = irc.waitFor((l) => l.command === "PART");
  await type("/close #rust");
  expect((await part).params).toEqual(["#rust"]);
});

test("/join alone in a channel you could not join again tries again", async () => {
  irc.ban("#rust");
  await reconnectUntilIn("#honk");
  m.setActive("alpha", "#rust");
  irc.unban("#rust");
  await type("/join");
  await until(() => inChannel("#rust"));
});

test("/join of an open channel you are not in waits for its JOIN to switch there", async () => {
  irc.ban("#rust");
  await reconnectUntilIn("#honk");
  m.setActive("alpha", "#honk");
  await type("/join #rust");
  await until(() => texts().some((t) => /#rust/.test(t) && /ban/i.test(t)));
  expect(active()).toBe(key("#honk"));
});

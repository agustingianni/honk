/**
 * Typing notices over a real connection (#190): the `+typing` TAGMSGs of others show in
 * the Buffer, and honk sends its own only with "sendTyping": true, when the server
 * lets the tag through (CLIENTTAGDENY).
 */
import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { tempDir } from "../testTempDir.ts";
import { IrcManager } from "./manager.ts";
import { findBuffer } from "./buffers.ts";
import { SEND_EVERY_MS } from "./typing.ts";

let irc: FakeIrcd;
let m: IrcManager;

const server = () => m.getSnapshot().servers.find((s) => s.id === "fake")!;
const typingIn = (name: string) => findBuffer(server(), name)?.typing ?? [];

/** Connects honk to `ircd` (a new fakeircd by default), in #honk with alice. */
async function start(ircd?: FakeIrcd, options: ConstructorParameters<typeof IrcManager>[0] = {}): Promise<void> {
  irc = ircd ?? (await FakeIrcd.start());
  m = new IrcManager(options);
  m.addServer({
    id: "fake",
    name: "fake",
    host: "127.0.0.1",
    port: irc.port,
    tls: false,
    nick: "goose",
    channels: ["#honk"],
    autoConnect: false,
  });
  await m.connectServer("fake");
  await until(() => Boolean(findBuffer(server(), "#honk")));
  irc.join("alice", "#honk");
  await until(() => findBuffer(server(), "#honk")!.users.some((u) => u.nick === "alice"));
}

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

test("alice's typing shows in the channel until her message comes", async () => {
  await start();
  irc.sendRaw("@+typing=active :alice!a@h TAGMSG #honk");
  await until(() => typingIn("#honk").length === 1);
  expect(typingIn("#honk")).toEqual(["alice"]);
  irc.sendRaw(":alice!a@h PRIVMSG #honk :hi");
  await until(() => typingIn("#honk").length === 0);
});

/** The TAGMSGs honk sent, as the server got them. */
const tagmsgs = () =>
  irc.received.filter((l) => l.command === "TAGMSG").map((l) => l.raw.replace(/;label=[^; ]*|label=[^; ]*;/, ""));

/** Types "hello" into #honk, then sends a message, so every line before it has arrived. */
async function typeAndSend(): Promise<void> {
  m.setActive("fake", "#honk");
  m.typed("hello");
  m.handleInput("hello");
  await irc.waitFor((l) => l.command === "PRIVMSG");
}

test('with "sendTyping": true, typing sends an active notice', async () => {
  await start(undefined, { settings: { sendTyping: true } });
  await typeAndSend();
  expect(tagmsgs()).toEqual(["@+typing=active TAGMSG #honk"]);
});

test('turning "sendTyping" off sends done for the message you are typing', async () => {
  const configPath = join(tempDir("typing"), "config.json");
  writeFileSync(configPath, JSON.stringify({ servers: [], sendTyping: true }));
  await start(undefined, { configPath, settings: { sendTyping: true } });
  m.setActive("fake", "#honk");
  m.typed("hel");
  await irc.waitFor((l) => l.command === "TAGMSG");
  expect(m.saveCoreSetting("sendTyping", false)).toBeUndefined();
  await until(() => tagmsgs().length === 2);
  expect(tagmsgs()).toEqual(["@+typing=active TAGMSG #honk", "@+typing=done TAGMSG #honk"]);
});

test("without the key, honk sends no typing notices", async () => {
  await start();
  await typeAndSend();
  expect(tagmsgs()).toEqual([]);
});

test("CLIENTTAGDENY=* stops the notices, and *,-typing lets them through", async () => {
  irc = await FakeIrcd.start();
  irc.clientTagDeny = "*";
  await start(irc, { settings: { sendTyping: true } });
  await typeAndSend();
  expect(tagmsgs()).toEqual([]);
  m.disconnectAll();
  await irc.stop();

  irc = await FakeIrcd.start();
  irc.clientTagDeny = "*,-typing";
  await start(irc, { settings: { sendTyping: true } });
  await typeAndSend();
  expect(tagmsgs()).toEqual(["@+typing=active TAGMSG #honk"]);
});

test("typing in a DM shows in the open DM, and opens none", async () => {
  await start();
  irc.sendRaw("@+typing=active :bob!b@h TAGMSG goose");
  m.openDm("fake", "alice");
  irc.sendRaw("@+typing=active :alice!a@h TAGMSG goose");
  await until(() => typingIn("alice").length === 1);
  expect(findBuffer(server(), "bob")).toBeUndefined();
});

test("your own typing from another client, and the typing of someone you ignore, do not show", async () => {
  await start();
  m.setIgnoreList("fake", ["alice"]);
  irc.join("carol", "#honk");
  irc.sendRaw("@+typing=active :goose!g@h TAGMSG #honk");
  irc.sendRaw("@+typing=active :alice!a@h TAGMSG #honk");
  irc.sendRaw("@+typing=active :carol!c@h TAGMSG #honk");
  await until(() => typingIn("#honk").length > 0);
  expect(typingIn("#honk")).toEqual(["carol"]);
});

test("a TAGMSG with no sender shows no typing", async () => {
  await start();
  irc.sendRaw("@+typing=active TAGMSG #honk");
  irc.sendRaw("@+typing=active :alice!a@h TAGMSG #honk");
  await until(() => typingIn("#honk").length > 0);
  expect(typingIn("#honk")).toEqual(["alice"]);
});

test("a part, a quit or a nick change ends the typing", async () => {
  await start();
  irc.join("bob", "#honk");
  irc.join("carol", "#honk");
  for (const nick of ["alice", "bob", "carol"]) irc.sendRaw(`@+typing=paused :${nick}!x@h TAGMSG #honk`);
  await until(() => typingIn("#honk").length === 3);
  irc.part("alice", "#honk");
  irc.quit("bob");
  irc.renick("carol", "carla");
  await until(() => typingIn("#honk").length === 0);
});

/** The text of every Line on the server, in every Buffer. */
const allText = () => Object.values(server().buffers).flatMap((b) => b.messages.map((x) => x.text));

/** Sends "hi" to #honk and waits for its Echo, so every answer to a line before it has come. */
async function sync(): Promise<void> {
  m.setActive("fake", "#honk");
  m.handleInput("sync line");
  await until(() => findBuffer(server(), "#honk")!.messages.some((x) => x.text === "sync line" && x.msgid !== undefined));
}

test("a typing notice the server refuses shows no error: a nick that left, or a +m channel", async () => {
  irc = await FakeIrcd.start();
  irc.join("bob", "#quiet");
  await start(irc, { settings: { sendTyping: true } });
  m.openDm("fake", "zed");
  m.setActive("fake", "zed");
  m.typed("are you there");
  irc.moderate("#quiet");
  m.handleInput("/join #quiet");
  await until(() => Boolean(findBuffer(server(), "#quiet")));
  m.setActive("fake", "#quiet");
  m.typed("hello");
  await sync();
  expect(tagmsgs()).toEqual(["@+typing=active TAGMSG zed", "@+typing=active TAGMSG #quiet"]);
  expect(irc.received.filter((l) => l.command === "TAGMSG").every((l) => l.raw.includes("label="))).toBe(true);
  expect(allText().filter((t) => /zed|#quiet|send|nick/i.test(t) && !t.includes("joined"))).toEqual([]);
});

test("without labeled-response, honk sends no typing notices", async () => {
  irc = await FakeIrcd.start();
  irc.withheldCaps.add("labeled-response");
  await start(irc, { settings: { sendTyping: true } });
  await typeAndSend();
  expect(tagmsgs()).toEqual([]);
});

test("a DM that takes the sender's casing when they write keeps no typing (review)", async () => {
  await start();
  m.openDm("fake", "dave");
  irc.sendRaw("@+typing=active :Dave!d@h TAGMSG goose");
  await until(() => typingIn("dave").length === 1);
  irc.sendRaw(":Dave!d@h PRIVMSG goose :hi");
  await until(() => findBuffer(server(), "Dave")?.messages.some((x) => x.text === "hi") === true);
  expect(typingIn("Dave")).toEqual([]);
});

test("when you are kicked, nobody shows as typing in that channel (review)", async () => {
  await start();
  irc.sendRaw("@+typing=paused :alice!a@h TAGMSG #honk");
  await until(() => typingIn("#honk").length === 1);
  irc.kick("alice", "#honk", "goose");
  await until(() => findBuffer(server(), "#honk")?.kicked === true);
  expect(typingIn("#honk")).toEqual([]);
});

test("a message to #Rust ends your typing there: no done notice follows (review)", async () => {
  await start(undefined, { settings: { sendTyping: true } });
  m.handleInput("/join #Rust");
  await until(() => Boolean(findBuffer(server(), "#Rust")));
  m.setActive("fake", "#Rust");
  m.typed("hi");
  m.handleInput("hi");
  m.typed("");
  await irc.waitFor((l) => l.command === "PRIVMSG");
  // A done would wait SEND_EVERY_MS after the active notice.
  await Bun.sleep(SEND_EVERY_MS + 300);
  expect(tagmsgs()).toEqual(["@+typing=active TAGMSG #Rust"]);
}, SEND_EVERY_MS + 5000);

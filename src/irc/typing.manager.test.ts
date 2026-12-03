/**
 * Typing notices over a real connection (#190): the `+typing` TAGMSGs of others show in
 * the Buffer, and honk sends its own only with "sendTyping": true, when the server
 * lets the tag through (CLIENTTAGDENY).
 */
import { afterEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";

let irc: FakeIrcd;
let m: IrcManager;

const server = () => m.getSnapshot().servers.find((s) => s.id === "fake")!;
const typingIn = (name: string) => server().buffers[name]?.typing ?? [];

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
  await until(() => Boolean(server().buffers["#honk"]));
  irc.join("alice", "#honk");
  await until(() => server().buffers["#honk"]!.users.some((u) => u.nick === "alice"));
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
const tagmsgs = () => irc.received.filter((l) => l.command === "TAGMSG").map((l) => l.raw);

/** Types "hello" into #honk, then sends a message, so every line before it has arrived. */
async function typeAndSend(): Promise<void> {
  m.setActive("fake", "#honk");
  m.typed("hello");
  m.handleInput("hello");
  await irc.waitFor((l) => l.command === "PRIVMSG");
}

test('with "sendTyping": true, typing sends an active notice', async () => {
  await start(undefined, { sendTyping: true });
  await typeAndSend();
  expect(tagmsgs()).toEqual(["@+typing=active TAGMSG #honk"]);
});

test("without the key, honk sends no typing notices", async () => {
  await start();
  await typeAndSend();
  expect(tagmsgs()).toEqual([]);
});

test("CLIENTTAGDENY=* stops the notices, and *,-typing lets them through", async () => {
  irc = await FakeIrcd.start();
  irc.clientTagDeny = "*";
  await start(irc, { sendTyping: true });
  await typeAndSend();
  expect(tagmsgs()).toEqual([]);
  m.disconnectAll();
  await irc.stop();

  irc = await FakeIrcd.start();
  irc.clientTagDeny = "*,-typing";
  await start(irc, { sendTyping: true });
  await typeAndSend();
  expect(tagmsgs()).toEqual(["@+typing=active TAGMSG #honk"]);
});

test("typing in a DM shows in the open DM, and opens none", async () => {
  await start();
  irc.sendRaw("@+typing=active :bob!b@h TAGMSG goose");
  m.openDm("fake", "alice");
  irc.sendRaw("@+typing=active :alice!a@h TAGMSG goose");
  await until(() => typingIn("alice").length === 1);
  expect(server().buffers["bob"]).toBeUndefined();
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

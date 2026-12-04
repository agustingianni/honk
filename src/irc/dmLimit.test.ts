import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { dmNames } from "./buffers.ts";

/**
 * "dmLimit" (#560): when a new DM goes over the limit, honk closes the DM that was quiet
 * longest, as /close does. It never closes a pinned DM, the DM on screen, or an unread
 * DM that you took part in.
 */

let irc: FakeIrcd;
let m: IrcManager;

const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
const dms = () => dmNames(server());

async function start(dmLimit: number | undefined, openDms: string[] = []): Promise<void> {
  m = new IrcManager({ dmLimit, markReadDelayMs: 20 });
  m.addServer({
    id: "alpha",
    name: "alpha",
    host: "127.0.0.1",
    port: irc.port,
    tls: false,
    nick: "goose",
    channels: ["#honk"],
    autoConnect: false,
  }, openDms);
  await m.connectServer("alpha");
  await until(() => Boolean(server().buffers["#honk"]));
}

/** `nick` sends you a DM, and honk shows it. A short sleep first, so each DM has its own time. */
async function dmFrom(nick: string, text = `hi from ${nick}`): Promise<void> {
  await Bun.sleep(3);
  irc.say(nick, "goose", text);
  await until(() => server().buffers[nick]?.messages.some((x) => x.text === text) === true);
}

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "alpha" });
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

test("a new DM over the limit closes the DM that was quiet longest", async () => {
  await start(2);
  await dmFrom("ann");
  await dmFrom("ben");
  await dmFrom("cat");
  expect(dms()).toEqual(["ben", "cat"]);
  // What state.json saves: a closed DM does not open again at the next start.
  expect(m.openDms()).toEqual({ alpha: ["ben", "cat"] });
});

test("without dmLimit, every DM stays open", async () => {
  await start(undefined);
  for (const nick of ["ann", "ben", "cat", "dan"]) await dmFrom(nick);
  expect(dms()).toEqual(["ann", "ben", "cat", "dan"]);
});

test("a pinned DM is never closed: the next quietest one is", async () => {
  await start(2);
  await dmFrom("ann");
  m.pin("alpha", "ann");
  await dmFrom("ben");
  await dmFrom("cat");
  expect(dms()).toEqual(["ann", "cat"]);
});

test("the DM on screen is never closed", async () => {
  await start(2);
  await dmFrom("ann");
  m.setActive("alpha", "ann");
  await dmFrom("ben");
  await dmFrom("cat");
  expect(dms()).toEqual(["ann", "cat"]);
  expect(m.getSnapshot().active?.buffer).toBe("ann");
});

test("an unread DM that you wrote in is never closed", async () => {
  await start(2);
  await dmFrom("ann");
  m.handleInput("/msg ann hello");
  await until(() => server().buffers.ann?.messages.some((x) => x.isSelf && x.text === "hello") === true);
  m.setActive("alpha", "#honk");
  await dmFrom("ann", "are you there?");
  expect(server().buffers.ann?.hasMention).toBe(true);
  expect(m.getSnapshot().active?.buffer).not.toBe("ann");
  await dmFrom("ben");
  await dmFrom("cat");
  expect(dms()).toEqual(["ann", "cat"]);
});

test("an unread DM that you opened with /query is never closed", async () => {
  await start(2);
  m.handleInput("/query ann");
  await until(() => dms().includes("ann"));
  m.setActive("alpha", "#honk");
  await dmFrom("ann");
  await dmFrom("ben");
  await dmFrom("cat");
  expect(dms()).toEqual(["ann", "cat"]);
});

test("a DM that you wrote in closes once you have read it", async () => {
  await start(2);
  await dmFrom("ann");
  m.setFocused(true);
  m.setActive("alpha", "ann");
  m.handleInput("hello");
  await until(() => server().buffers.ann?.messages.some((x) => x.isSelf && x.text === "hello") === true);
  await until(() => server().buffers.ann?.hasMention === false);
  m.setActive("alpha", "#honk");
  await dmFrom("ben");
  await dmFrom("cat");
  expect(dms()).toEqual(["ben", "cat"]);
});

test("the DMs open at the last quit all open again, even over the limit, so the one on screen stays", async () => {
  await start(2, ["ann", "ben", "cat"]);
  expect(dms()).toEqual(["ann", "ben", "cat"]);
});

test("a DM that History brings back competes by its old time, and does not close a newer DM", async () => {
  await start(1);
  await dmFrom("ben");
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();
  irc.sendRaw(":fake.irc BATCH +h1 chathistory ann");
  irc.sendRaw(`@batch=h1;time=${yesterday};msgid=old1 :ann!a@h PRIVMSG $NICK :old news`);
  irc.sendRaw(":fake.irc BATCH -h1");
  await until(() => dms().includes("ann"));
  expect(dms()).toEqual(["ann", "ben"]);
  await dmFrom("cat");
  expect(dms()).toEqual(["cat"]);
});

test("an unread DM that you wrote in is never closed, even after /clear", async () => {
  await start(2);
  await dmFrom("ann");
  m.setActive("alpha", "ann");
  m.handleInput("hello");
  await until(() => server().buffers.ann?.messages.some((x) => x.isSelf && x.text === "hello") === true);
  m.handleInput("/clear");
  await until(() => server().buffers.ann?.messages.length === 0);
  m.setActive("alpha", "#honk");
  await dmFrom("ann", "are you there?");
  await dmFrom("ben");
  await dmFrom("cat");
  expect(dms()).toEqual(["ann", "cat"]);
});

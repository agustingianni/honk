/**
 * Bots (#378): a nick whose line carries the `bot` tag (a JOIN too, #671), or that
 * 335 in /whois calls a bot, gets a mark in the user list and on its Lines, until it
 * quits. A NICK moves the mark. With countBotUnread: false, a bot line adds nothing
 * to the unread count.
 */
import { afterEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { findBuffer } from "./buffers.ts";

let irc: FakeIrcd;
let m: IrcManager;

const server = () => m.getSnapshot().servers.find((s) => s.id === "fake")!;
const honk = () => findBuffer(server(), "#honk")!;
const lineOf = (text: string) => honk().messages.find((x) => x.text === text);
const bots = () => (honk().users ?? []).filter((u) => u.bot).map((u) => u.nick);

async function start(options: ConstructorParameters<typeof IrcManager>[0] = {}): Promise<void> {
  irc = await FakeIrcd.start();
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
  irc.join("ci", "#honk");
  irc.join("alice", "#honk");
  await until(() => (honk().users ?? []).some((u) => u.nick === "alice"));
  // Off #honk, so its lines are unread.
  m.setActive("fake", STATUS_BUFFER);
}

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

test("a PRIVMSG with the bot tag marks the nick in the user list and on its Line", async () => {
  await start();
  irc.sendRaw("@bot :ci!c@host PRIVMSG #honk :build passed");
  irc.sendRaw(":alice!a@host PRIVMSG #honk :nice");
  await until(() => Boolean(lineOf("nice")));
  expect(bots()).toEqual(["ci"]);
  expect(lineOf("build passed")?.bot).toBe(true);
  expect(lineOf("nice")?.bot).toBeUndefined();
});

test("a NICK change moves the mark to the new nick", async () => {
  await start();
  irc.sendRaw("@bot :ci!c@host PRIVMSG #honk :build passed");
  await until(() => bots().length === 1);
  irc.renick("ci", "ci2");
  await until(() => (honk().users ?? []).some((u) => u.nick === "ci2"));
  expect(bots()).toEqual(["ci2"]);
  // A line without the tag from the new nick still shows the mark.
  irc.sendRaw(":ci2!c@host PRIVMSG #honk :deploy done");
  await until(() => Boolean(lineOf("deploy done")));
  expect(lineOf("deploy done")?.bot).toBe(true);
});

test("the mark goes when the bot quits, and does not pass to a new nick of that name", async () => {
  await start();
  irc.sendRaw("@bot :ci!c@host PRIVMSG #honk :build passed");
  await until(() => bots().length === 1);
  irc.quit("ci");
  await until(() => !(honk().users ?? []).some((u) => u.nick === "ci"));
  irc.join("ci", "#honk");
  irc.sendRaw(":ci!c@host PRIVMSG #honk :i am a person");
  await until(() => Boolean(lineOf("i am a person")));
  expect(bots()).toEqual([]);
  expect(lineOf("i am a person")?.bot).toBeUndefined();
});

test("335 in a /whois reply marks the nick", async () => {
  await start();
  irc.setWhoisLines("ci", ["335 :is a \x02Bot\x02 on fake.irc"]);
  m.runCommandOn("fake", "/whois ci");
  await until(() => bots().length === 1);
  expect(bots()).toEqual(["ci"]);
});

test("with countBotUnread: false, a bot line does not raise unread, but a Mention from a bot still marks the buffer", async () => {
  await start({ settings: { countBotUnread: false } });
  irc.sendRaw("@bot :ci!c@host PRIVMSG #honk :build passed");
  irc.sendRaw(":alice!a@host PRIVMSG #honk :nice");
  await until(() => Boolean(lineOf("nice")));
  expect(honk().unread).toBe(1);
  expect(honk().hasMention).toBe(false);
  irc.sendRaw("@bot :ci!c@host PRIVMSG #honk :goose: your build failed");
  await until(() => Boolean(lineOf("goose: your build failed")));
  expect(honk().unread).toBe(1);
  expect(honk().hasMention).toBe(true);
});

test("by default, a bot line raises unread as any line does", async () => {
  await start();
  irc.sendRaw("@bot :ci!c@host PRIVMSG #honk :build passed");
  await until(() => Boolean(lineOf("build passed")));
  expect(honk().unread).toBe(1);
});

test("the mark goes when the bot leaves the last channel honk shares with it", async () => {
  await start();
  irc.sendRaw("@bot :ci!c@host PRIVMSG #honk :build passed");
  await until(() => bots().length === 1);
  irc.part("ci", "#honk");
  await until(() => !(honk().users ?? []).some((u) => u.nick === "ci"));
  // A person takes the nick ci and joins.
  irc.join("ci", "#honk");
  irc.sendRaw(":ci!c@host PRIVMSG #honk :i am a person");
  await until(() => Boolean(lineOf("i am a person")));
  expect(bots()).toEqual([]);
  expect(lineOf("i am a person")?.bot).toBeUndefined();
});

test("an old line with the bot tag shows as a bot line, but does not mark the nick", async () => {
  await start();
  irc.sendRaw("@bot;time=2020-01-01T00:00:00.000Z :ci!c@host PRIVMSG #honk :old build passed");
  irc.sendRaw("@bot;time=2020-01-01T00:00:01.000Z :ci!c@host NOTICE #honk :old notice");
  await until(() => Boolean(lineOf("old notice")));
  expect([lineOf("old build passed")?.bot, lineOf("old notice")?.bot]).toEqual([true, true]);
  expect(bots()).toEqual([]);
});

test("a draft/multiline message with the bot tag marks the nick and its Line", async () => {
  await start();
  irc.sendRaw("@bot :ci!c@host BATCH +m draft/multiline #honk");
  irc.sendRaw("@batch=m;bot :ci!c@host PRIVMSG #honk :build");
  irc.sendRaw("@batch=m;bot :ci!c@host PRIVMSG #honk :passed");
  irc.sendRaw(":fake.irc BATCH -m");
  await until(() => Boolean(lineOf("build\npassed")));
  expect(lineOf("build\npassed")?.bot).toBe(true);
  expect(bots()).toEqual(["ci"]);
});

test("a History line with the bot tag is a bot line, and with countBotUnread: false it is not unread", async () => {
  await start({ settings: { countBotUnread: false } });
  const at = (s: number) => new Date(Date.now() - 60_000 + s * 1000).toISOString();
  irc.sendRaw(`@time=${at(0)} :$NICK!g@h MARKREAD #honk timestamp=${at(0)}`);
  irc.sendRaw(":fake.irc BATCH +h1 chathistory #honk");
  irc.sendRaw(`@batch=h1;time=${at(1)};msgid=h1;bot :ci!c@host PRIVMSG #honk :build passed`);
  irc.sendRaw(`@batch=h1;time=${at(2)};msgid=h2 :alice!a@host PRIVMSG #honk :nice`);
  irc.sendRaw(":fake.irc BATCH -h1");
  await until(() => Boolean(lineOf("nice")));
  expect(lineOf("build passed")?.bot).toBe(true);
  expect(honk().unread).toBe(1);
});

test("with countBotUnread: false, a read marker from another client does not count bot lines", async () => {
  await start({ settings: { countBotUnread: false } });
  const before = Date.now() - 1000;
  irc.sendRaw("@bot :ci!c@host PRIVMSG #honk :build passed");
  irc.sendRaw(":alice!a@host PRIVMSG #honk :nice");
  irc.sendRaw(":alice!a@host PRIVMSG #honk :more");
  await until(() => honk().unread === 2);
  // Another client read up to before these lines: honk counts again from the marker.
  irc.setReadMarker("#honk", before);
  irc.sendRaw(`:$NICK!g@h MARKREAD #honk timestamp=${new Date(before).toISOString()}`);
  await irc.synced();
  expect(honk().unread).toBe(2);
});

test("an old draft/multiline message with the bot tag is a bot line, but does not mark the nick", async () => {
  await start();
  irc.sendRaw("@bot;time=2020-01-01T00:00:00.000Z :ci!c@host BATCH +m draft/multiline #honk");
  irc.sendRaw("@batch=m;bot :ci!c@host PRIVMSG #honk :old build");
  irc.sendRaw("@batch=m;bot :ci!c@host PRIVMSG #honk :passed");
  irc.sendRaw(":fake.irc BATCH -m");
  await until(() => Boolean(lineOf("old build\npassed")));
  expect(lineOf("old build\npassed")?.bot).toBe(true);
  expect(bots()).toEqual([]);
});

test("a JOIN with the bot tag marks the nick before it says anything (#671)", async () => {
  await start();
  irc.sendRaw("@bot :helpbot!h@host JOIN #honk");
  await until(() => (honk().users ?? []).some((u) => u.nick === "helpbot"));
  expect(bots()).toEqual(["helpbot"]);
});

test("a JOIN without the bot tag leaves the nick with the people", async () => {
  await start();
  irc.sendRaw(":helper!h@host JOIN #honk");
  await until(() => (honk().users ?? []).some((u) => u.nick === "helper"));
  expect(bots()).toEqual([]);
});

test("an old JOIN with the bot tag does not mark the nick", async () => {
  await start();
  irc.sendRaw("@bot;time=2020-01-01T00:00:00.000Z :helpbot!h@host JOIN #honk");
  await until(() => (honk().users ?? []).some((u) => u.nick === "helpbot"));
  expect(bots()).toEqual([]);
});

test("your own JOIN with the bot tag does not mark you", async () => {
  await start();
  irc.sendRaw("@bot :goose!g@host JOIN #other");
  await until(() => Boolean(findBuffer(server(), "#other")));
  expect((findBuffer(server(), "#other")!.users ?? []).filter((u) => u.bot)).toEqual([]);
});

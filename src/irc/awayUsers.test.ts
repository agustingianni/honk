/**
 * Away users (#189): with away-notify, an AWAY from someone in your channels marks them
 * away in the user list, and an AWAY with no text brings them back. A WHO after you
 * join a channel gives the away state (and the bot flag) of everyone already in it.
 */
import { afterEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { WHOX_TOKEN } from "./replies.ts";

let irc: FakeIrcd;
let m: IrcManager;

const server = () => m.getSnapshot().servers.find((s) => s.id === "fake")!;
const honk = () => server().buffers["#honk"]!;
const users = () => honk().users ?? [];
const away = () => users().filter((u) => u.away).map((u) => u.nick);

/** Connects honk to `ircd` (a new fakeircd by default), in #honk with alice. */
async function start(ircd?: FakeIrcd): Promise<void> {
  irc = ircd ?? (await FakeIrcd.start());
  m = new IrcManager();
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
  await until(() => users().some((u) => u.nick === "alice"));
}

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

test("an AWAY marks the nick away in the user list, and an AWAY with no text brings it back", async () => {
  await start();
  irc.setAway("alice", "lunch");
  await until(() => away().length === 1);
  expect(away()).toEqual(["alice"]);
  irc.setAway("alice", null);
  await until(() => away().length === 0);
});

test("after the join, a WHO gives the away state of users who were away before, and shows nothing", async () => {
  irc = await FakeIrcd.start();
  irc.setUsers("#honk", ["alice", "bob"]);
  irc.setAway("bob", "lunch");
  await start(irc);
  await until(() => away().length === 1);
  expect(away()).toEqual(["bob"]);
  expect(irc.received.find((l) => l.command === "WHO")?.raw).toBe("WHO #honk");
  // The reply is honk's own: no "#honk: 3 people" anywhere.
  for (const buf of Object.values(server().buffers)) {
    expect(buf.messages.filter((x) => x.text.includes("people") || x.text.includes("lunch"))).toEqual([]);
  }
});

test("with WHOX and BOT=B, the WHO after the join asks for the WHOX fields, and its rows mark away users and bots", async () => {
  irc = await FakeIrcd.start();
  irc.whox = true;
  irc.botMode = true;
  irc.bots.add("ci");
  irc.setUsers("#honk", ["alice", "bob", "ci"]);
  irc.setAway("bob", "lunch");
  await start(irc);
  await until(() => away().length === 1 && users().some((u) => u.bot));
  expect(away()).toEqual(["bob"]);
  expect(users().filter((u) => u.bot).map((u) => u.nick)).toEqual(["ci"]);
  expect(irc.received.find((l) => l.command === "WHO")?.raw).toBe(`WHO #honk %tcuhnfar,${WHOX_TOKEN}`);
});

test("without away-notify, the WHO still marks bots but not away users: nothing would say when they come back", async () => {
  irc = await FakeIrcd.start();
  irc.withheldCaps.add("away-notify");
  irc.botMode = true;
  irc.bots.add("ci");
  irc.setUsers("#honk", ["alice", "bob", "ci"]);
  irc.setAway("bob", "lunch");
  await start(irc);
  await until(() => users().some((u) => u.bot));
  expect(away()).toEqual([]);
});

test("a CHGHOST changes the host quietly: no quit and no join (#189)", async () => {
  await start();
  const before = honk().messages.length;
  irc.sendRaw(":alice!a@old.host CHGHOST a new.host");
  irc.sendRaw(":alice!a@new.host PRIVMSG #honk :still here");
  await until(() => honk().messages.some((x) => x.text === "still here"));
  expect(honk().messages.slice(before).map((x) => `${x.kind} ${x.text}`)).toEqual(["message still here"]);
  expect(users().some((u) => u.nick === "alice")).toBe(true);
});

test("an old AWAY, such as one a Bouncer plays back, changes nothing", async () => {
  await start();
  irc.sendRaw("@time=2020-01-01T00:00:00.000Z :alice!a@h AWAY :gone in 2020");
  irc.sendRaw(":alice!a@h PRIVMSG #honk :here now");
  await until(() => honk().messages.some((x) => x.text === "here now"));
  expect(away()).toEqual([]);
});

test("the WHO row for your own nick does not mark you away: your /away does, in the user list", async () => {
  await start();
  m.runCommandOn("fake", "/away lunch");
  await until(() => server().away === "lunch");
  m.runCommandOn("fake", "/join #rust");
  await until(() => irc.received.some((l) => l.raw === "WHO #rust"));
  const rust = () => server().buffers["#rust"]?.users ?? [];
  // The WHO of #rust shows goose with G. Then a line that comes after it.
  irc.join("alice", "#rust");
  await until(() => rust().some((u) => u.nick === "alice"));
  expect(rust().filter((u) => u.away).map((u) => u.nick)).toEqual([]);
});

test("without away-notify and BOT=, honk sends no WHO after the join: the reply would change nothing", async () => {
  irc = await FakeIrcd.start();
  irc.withheldCaps.add("away-notify");
  await start(irc);
  irc.sendRaw(":alice!a@h PRIVMSG #honk :done");
  await until(() => honk().messages.some((x) => x.text === "done"));
  expect(irc.received.filter((l) => l.command === "WHO")).toEqual([]);
});

test("the WHO after a join waits behind the lines you type, as History does", async () => {
  irc = await FakeIrcd.start();
  // No SAFERATE: honk paces its lines with a token bucket.
  irc.safeRate = false;
  await start(irc);
  // The token bucket sends 5 lines at once, then 1 a second. The JOIN goes first, and
  // your lines after it still wait for seconds when the server's JOIN comes back.
  m.handleInput("/join #rust");
  for (let i = 1; i <= 8; i++) m.handleInput(`/msg alice early ${i}`);
  await until(() => Boolean(server().buffers["#rust"]), 5000);
  m.handleInput("/msg alice typed after the join");
  await until(() => irc.received.some((l) => l.command === "WHO" && l.params[0] === "#rust"), 12000);
  await until(() => irc.received.some((l) => l.raw === "PRIVMSG alice :typed after the join"), 12000);
  const order = irc.received.map((l) => l.raw);
  expect(order.indexOf("PRIVMSG alice :typed after the join")).toBeGreaterThan(-1);
  expect(order.indexOf("PRIVMSG alice :typed after the join")).toBeLessThan(order.indexOf("WHO #rust"));
}, 20000);

test("with WHOX, the end of honk's own WHO does not answer a /who you typed meanwhile", async () => {
  irc = await FakeIrcd.start();
  irc.whox = true;
  await start(irc);
  // Honk's WHOX reply ends with a 315 for #honk, then the reply to your /who.
  m.handleInput("/who #honk");
  irc.sendRaw(`:fake.irc 354 goose ${WHOX_TOKEN} #honk ~a fake.host alice H@ 0 :alice`);
  irc.sendRaw(":fake.irc 315 goose #honk :End of /WHO list.");
  await until(() => irc.received.filter((l) => l.command === "WHO").length === 2);
  const lines = () => Object.values(server().buffers).flatMap((b) => b.messages.map((x) => x.text));
  await until(() => lines().some((t) => t.startsWith("#honk: ")));
  expect(lines().filter((t) => t.includes("No one matches"))).toEqual([]);
});

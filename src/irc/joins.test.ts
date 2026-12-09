import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { FAST_RECONNECT, until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { reloadWith, testConfigPath } from "./testReload.ts";

/**
 * What honk remembers between a /join, a /part, a /cycle, a kick and a reconnect: the
 * channels you closed, the keys it joins with, and the /join requests waiting for
 * their JOIN.
 */

let irc: FakeIrcd;
let m: IrcManager;
let configPath: string;
/** Each newConnection gives the config a new realname. */
let logins = 0;

const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
const open = () => server().bufferOrder;
const active = () => m.getSnapshot().active?.buffer;
const inChannel = (channel: string) => irc.channelList()[channel]?.some((n) => n.endsWith("goose")) === true;
const connected = () => server().status === "connected";
const texts = (buffer: string) => server().buffers[buffer]?.messages.map((x) => x.text) ?? [];
/** The channels honk sent a JOIN for, after the first `from` lines fakeircd received. */
const joinedSince = (from: number) =>
  irc.received
    .slice(from)
    .filter((l) => l.command === "JOIN")
    .flatMap((l) => (l.params[0] ?? "").split(","));

/** Runs a typed line and waits for the snapshot, which the manager updates in a microtask. */
async function type(line: string): Promise<void> {
  m.handleInput(line);
  await Bun.sleep(0);
}

/** Waits until fakeircd has every line honk sent so far, and honk has its answers. */
async function marker(): Promise<void> {
  const seen = irc.waitFor((l) => l.command === "PRIVMSG" && l.params[1] === "marker");
  m.runCommandOn("alpha", "/msg #honk marker");
  await seen;
  await irc.synced();
}

/** Disconnects and connects again with the same Session, until honk is back in #honk. */
async function reconnect(): Promise<void> {
  m.disconnectServer("alpha");
  await until(() => !inChannel("#honk"));
  await m.connectServer("alpha");
  await until(() => connected() && inChannel("#honk"));
  await marker();
}

/**
 * Connects again with a new Session, as a changed config does: a /reload with a new
 * realname, which changes the login. A reconnect of the same Session rejoins what it is
 * in anyway; a new Session joins what honk wants.
 */
async function newConnection(channels?: string[]): Promise<void> {
  const config = server().config;
  const from = irc.received.length;
  logins += 1;
  const changed = { ...config, ...(channels ? { channels } : {}), realname: `goose ${logins}` };
  expect(reloadWith(m, configPath, [changed])).toBe(`Reloaded ${configPath}: reconnected alpha.`);
  await until(() => connected() && joinedSince(from).includes("#honk"));
  await marker();
}

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "alpha" });
  configPath = testConfigPath();
  m = new IrcManager({ protocol: FAST_RECONNECT, configPath });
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
  setSystemTime();
  m.disconnectAll();
  await irc.stop();
});

test("a closed channel that the server joins you to again is joined by a new connection", async () => {
  await type("/close #rust");
  await until(() => !inChannel("#rust"));
  // As SAJOIN, or another client of yours on a Bouncer, would.
  irc.sendRaw(":goose!u@h JOIN #rust");
  await until(() => open().includes("#rust"));
  const from = irc.received.length;
  await newConnection();
  expect(joinedSince(from)).toContain("#rust");
});

test("a /join of a closed channel that the server refuses still takes it back: a reconnect joins it", async () => {
  await type("/close #rust");
  await until(() => !inChannel("#rust"));
  irc.ban("#rust");
  await type("/join #rust");
  await marker();
  irc.unban("#rust");
  await reconnect();
  await until(() => inChannel("#rust"));
});

test("after /join 0 and a JOIN, a PART the server sends does not mark that channel left", async () => {
  m.setActive("alpha", "#rust");
  await type("/join 0");
  await until(() => texts("#rust").some((t) => t.startsWith("Leave all")));
  await type("/join 0");
  await until(() => !open().includes("#rust") && !open().includes("#honk"));
  // Another client of yours on a Bouncer joins #rust, and later parts it.
  irc.sendRaw(":goose!u@h JOIN #rust");
  await until(() => open().includes("#rust"));
  irc.sendRaw(":goose!u@h PART #rust :bye");
  await until(() => !open().includes("#rust"));
  const from = irc.received.length;
  m.disconnectServer("alpha");
  await m.connectServer("alpha");
  await until(() => connected() && joinedSince(from).length > 0);
  await marker();
  expect(joinedSince(from)).toEqual(["#rust"]);
});

test("a /join moves the view once: a later JOIN the server makes for that channel does not", async () => {
  await type("/join #go");
  await until(() => active() === "#go");
  m.setActive("alpha", "#honk");
  irc.sendRaw(":goose!u@h PART #go");
  await until(() => !open().includes("#go"));
  irc.sendRaw(":goose!u@h JOIN #go");
  await until(() => open().includes("#go"));
  expect(active()).toBe("#honk");
});

test("a /join cut off by a lost connection no longer moves the view when a JOIN comes later", async () => {
  m.setActive("alpha", "#honk");
  irc.silence("#go");
  await type("/join #go");
  await until(() => joinedSince(0).includes("#go"));
  irc.drop();
  await until(() => server().status === "reconnecting");
  await until(() => connected());
  await marker();
  irc.sendRaw(":goose!u@h JOIN #go");
  await until(() => open().includes("#go"));
  expect(active()).toBe("#honk");
});

test("a /join answered after 30 s no longer moves the view", async () => {
  m.setActive("alpha", "#honk");
  irc.silence("#go");
  await type("/join #go");
  await until(() => joinedSince(0).includes("#go"));
  await irc.synced();
  setSystemTime(new Date(Date.now() + 31_000));
  irc.sendRaw(":goose!u@h JOIN #go");
  await irc.synced();
  expect(open()).toContain("#go");
  expect(active()).toBe("#honk");
});

test("a closed channel stays closed when the casemapping changes: a reconnect does not join it", async () => {
  await newConnection(["#honk", "#rust", "#x[1]"]);
  await until(() => inChannel("#x[1]"));
  await type("/close #x[1]");
  await until(() => !inChannel("#x[1]"));
  // In rfc1459, "#x[1]" and "#x{1}" are the same name.
  irc.casemapping = "rfc1459";
  const from = irc.received.length;
  await reconnect();
  expect(joinedSince(from)).not.toContain("#x[1]");
});

/** Joins #locked with its key. */
async function inLocked(): Promise<void> {
  irc.setKey("#locked", "sekrit");
  await type("/join #locked sekrit");
  await until(() => inChannel("#locked") && open().includes("#locked"));
  m.setActive("alpha", "#locked");
}

test("a /cycle whose JOIN is refused keeps the key, for the /join back", async () => {
  await inLocked();
  irc.setKey("#locked", "newkey");
  await type("/cycle");
  await until(() => server().buffers["#locked"]?.kicked === true);
  irc.setKey("#locked", "sekrit");
  const join = irc.waitFor((l) => l.command === "JOIN");
  await type("/join");
  expect((await join).params).toEqual(["#locked", "sekrit"]);
});

test("/cycle in a channel you were kicked from joins with its key", async () => {
  await inLocked();
  irc.kick("op", "#locked", "goose");
  await until(() => server().buffers["#locked"]?.kicked === true);
  const join = irc.waitFor((l) => l.command === "JOIN");
  await type("/cycle");
  expect((await join).params).toEqual(["#locked", "sekrit"]);
});

test("a refused JOIN after a /cycle that came back is only an error", async () => {
  await inLocked();
  await type("/cycle");
  await until(() => texts("#locked").filter((t) => t === "You joined #locked").length === 2);
  irc.sendRaw(":fake.irc 474 $NICK #locked :Cannot join channel (+b)");
  await irc.synced();
  expect(server().buffers["#locked"]?.kicked).not.toBe(true);
});

test("closing a kicked channel forgets its key: a /join of it sends none", async () => {
  await inLocked();
  irc.kick("op", "#locked", "goose");
  await until(() => server().buffers["#locked"]?.kicked === true);
  await type("/close #locked");
  const join = irc.waitFor((l) => l.command === "JOIN");
  await type("/join #locked");
  expect((await join).params).toEqual(["#locked"]);
});

test("joins honk makes on its own say no 'You joined': at startup, after a reconnect, and on a new login", async () => {
  const joinLines = () => texts("#honk").filter((t) => t === "You joined #honk");
  expect(joinLines()).toEqual([]);
  await reconnect();
  await newConnection();
  expect(joinLines()).toEqual([]);
});

test("a /join, and a JOIN the server makes for you, still say 'You joined'", async () => {
  await type("/join #go");
  await until(() => texts("#go").includes("You joined #go"));
  // As SAJOIN would, for a channel honk did not ask for.
  irc.sendRaw(":goose!u@h JOIN #forced");
  await until(() => texts("#forced").includes("You joined #forced"));
});

test("a /join after a reconnect, of a channel you closed before it, still says 'You joined'", async () => {
  await type("/close #rust");
  await until(() => !inChannel("#rust"));
  await reconnect();
  await type("/join #rust");
  await until(() => texts("#rust").includes("You joined #rust"));
});

test("a JOIN the server makes for you after it refused honk's own still says 'You joined'", async () => {
  irc.ban("#rust");
  irc.drop();
  await until(() => !inChannel("#honk"));
  await until(() => connected() && inChannel("#honk"));
  await marker();
  expect(inChannel("#rust")).toBe(false);
  irc.unban("#rust");
  // As SAJOIN would.
  irc.sendRaw(":goose!u@h JOIN #rust");
  await until(() => texts("#rust").includes("You joined #rust"));
});

test("honk's own JOIN that the server forwards to another channel says no 'You joined' there", async () => {
  irc.forward("#old", "#new");
  await newConnection(["#honk", "#old"]);
  await until(() => inChannel("#new") && Boolean(server().buffers["#new"]));
  await marker();
  expect(texts("#new").filter((t) => t.startsWith("You joined"))).toEqual([]);
});

test("honk's own JOIN that got no answer for 60 s no longer hides a later JOIN's 'You joined'", async () => {
  irc.silence("#rust");
  const from = irc.received.length;
  await reconnect();
  expect(joinedSince(from)).toContain("#rust");
  setSystemTime(new Date(Date.now() + 61_000));
  irc.sendRaw(":goose!u@h JOIN #rust");
  await until(() => texts("#rust").includes("You joined #rust"));
});

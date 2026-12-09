import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { fakeClock } from "../fakeClock.ts";
import { ASK_TIMEOUT_MS, CtcpQueries } from "./ctcpQueries.ts";
import { IrcManager } from "./manager.ts";
import { nameKey } from "./protocol/casemapping.ts";
import { parseCtcp, type Snapshot } from "./protocol/index.ts";
import { findBuffer } from "./buffers.ts";

/** The state of an event on a server where your nick is goose. */
const CTX: Snapshot = {
  nick: "goose",
  casemapping: "rfc1459",
  network: undefined,
  isBouncer: false,
  fold: (name) => nameKey(name, "rfc1459"),
};

/**
 * CtcpQueries on a fake clock. `reply` sends it a NOTICE from `from`; `shown` holds
 * each line it shows as "asked: text" or "status: text".
 */
function setup() {
  const shown: string[] = [];
  const clock = fakeClock(1_733_061_802_000);
  const queries = new CtcpQueries(
    { show: (_id, text, asked) => void shown.push(`${asked ? "asked" : "status"}: ${text}`) },
    clock,
  );
  const reply = (from: string, text: string, o: { target?: string; serverId?: string } = {}) => {
    const ctcp = parseCtcp(text);
    const v = { type: "notice" as const, from, target: o.target ?? "goose", text, ...(ctcp ? { ctcp } : {}) };
    queries.notice(o.serverId ?? "lab", v, CTX);
  };
  return { shown, clock, queries, reply };
}

describe("CtcpQueries", () => {
  test("ask gives what goes between the \\x01; a PING with no text gets the time in ms", () => {
    const { queries } = setup();
    expect(queries.ask("lab", "bob", "VERSION", "")).toBe("VERSION");
    expect(queries.ask("lab", "bob", "USERINFO", "a b")).toBe("USERINFO a b");
    expect(queries.ask("lab", "bob", "PING", "")).toBe("PING 1733061802000");
    expect(queries.ask("lab", "bob", "PING", "hi")).toBe("PING hi");
  });

  test("the reply to /ping shows the round trip in ms", () => {
    const { shown, clock, queries, reply } = setup();
    const sent = queries.ask("lab", "bob", "PING", "");
    clock.advance(184);
    reply("Bob", `\x01${sent}\x01`);
    expect(shown).toEqual(["asked: Bob: 184 ms"]);
  });

  test("a VERSION reply you asked for shows where command replies go, once", () => {
    const { shown, clock, queries, reply } = setup();
    queries.ask("lab", "bob", "VERSION", "");
    reply("bob", "\x01VERSION WeeChat 4.1\x01");
    clock.advance(2000);
    reply("bob", "\x01VERSION WeeChat 4.1\x01");
    expect(shown).toEqual(["asked: bob: VERSION WeeChat 4.1", "status: bob: VERSION WeeChat 4.1"]);
  });

  test("a reply nobody asked for shows in *status, at most one per server every 2 seconds", () => {
    const { shown, clock, reply } = setup();
    for (let i = 0; i < 5; i++) reply(`n${i}`, "\x01VERSION spam\x01");
    reply("alice", "\x01PING 1\x01", { serverId: "other" });
    clock.advance(1999);
    reply("bob", "\x01TIME noon\x01");
    clock.advance(1);
    reply("carol", "\x01TIME noon\x01");
    expect(shown).toEqual(["status: n0: VERSION spam", "status: alice: PING 1", "status: carol: TIME noon"]);
  });

  test("a PING reply with another text, from someone else, or too late was not asked for", () => {
    const { shown, clock, queries, reply } = setup();
    queries.ask("lab", "bob", "PING", "");
    reply("bob", "\x01PING 999\x01");
    clock.advance(2000);
    reply("alice", "\x01PING 1733061802000\x01");
    clock.advance(ASK_TIMEOUT_MS);
    reply("bob", "\x01PING 1733061802000\x01");
    expect(shown).toEqual([
      "status: bob: PING 999",
      "status: alice: PING 1733061802000",
      "status: bob: PING 1733061802000",
    ]);
  });

  test("forget drops a server's queries and its wait between replies nobody asked for, not another server's", () => {
    const { shown, queries, reply } = setup();
    const sent = queries.ask("lab", "bob", "PING", "");
    queries.ask("other", "bob", "VERSION", "");
    reply("n1", "\x01VERSION spam\x01");
    queries.forget("lab");
    reply("bob", `\x01${sent}\x01`);
    reply("bob", "\x01VERSION x\x01", { serverId: "other" });
    expect(shown).toEqual(["status: n1: VERSION spam", `status: bob: ${sent}`, "asked: bob: VERSION x"]);
  });

  test("an ACTION, a plain notice, one to a channel, your own, or one from a server shows nothing here", () => {
    const { shown, reply } = setup();
    reply("bob", "\x01ACTION waves\x01");
    reply("bob", "VERSION");
    reply("bob", "\x01VERSION x\x01", { target: "#rust" });
    reply("goose", "\x01VERSION honk\x01", { target: "bob" });
    reply("Goose", "\x01VERSION honk\x01");
    reply("irc.example.org", "\x01VERSION x\x01");
    expect(shown).toEqual([]);
  });
});

describe("/ctcp and /ping over a connection", () => {
  let irc: FakeIrcd;
  let m: IrcManager;

  const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
  const texts = (buffer: string) => findBuffer(server(), buffer)?.messages.map((x) => x.text) ?? [];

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
      channels: ["#rust"],
      autoConnect: false,
    });
    await m.connectServer("alpha");
    await until(() => (findBuffer(server(), "#rust")?.users ?? []).some((u) => u.nick === "goose"));
    m.setActive("alpha", "#rust");
  });

  afterEach(async () => {
    m.disconnectAll();
    await irc.stop();
  });

  test("a VERSION reply after /ctcp shows in the Buffer on screen", async () => {
    const sent = irc.waitFor((l) => l.command === "PRIVMSG");
    m.handleInput("/ctcp alice version");
    expect((await sent).params).toEqual(["alice", "\x01VERSION\x01"]);
    await until(() => texts("#rust").includes("alice: VERSION fakeircd 1.0"));
    expect(texts("*status")).not.toContain("alice: VERSION fakeircd 1.0");
    expect(Object.keys(server().buffers)).not.toContain("alice");
  });

  test("/ping shows the round trip", async () => {
    irc.ctcpDelayMs = 50;
    m.handleInput("/ping alice");
    await until(() => texts("#rust").some((t) => /^alice: \d+ ms$/.test(t)));
    const ms = Number(/(\d+) ms/.exec(texts("#rust").find((t) => t.endsWith(" ms"))!)![1]);
    expect(ms).toBeGreaterThanOrEqual(45);
  });

  test("a CTCP reply in a History batch shows nothing", async () => {
    irc.sendRaw("BATCH +h1 chathistory goose");
    irc.sendRaw("@batch=h1;time=2026-12-01T14:00:00.000Z :bob!b@host NOTICE goose :\x01VERSION old\x01");
    irc.sendRaw("BATCH -h1");
    irc.sendRaw(":bob!b@host PRIVMSG #rust :done");
    await until(() => texts("#rust").includes("done"));
    const all = Object.values(server().buffers).flatMap((b) => b.messages.map((x) => x.text));
    expect(all.some((t) => t.includes("VERSION old"))).toBe(false);
  });

  test("a CTCP reply a bouncer plays back outside a batch, with an old server time, shows nothing", async () => {
    const old = new Date(Date.now() - 3_600_000).toISOString();
    irc.sendRaw(`@time=${old} :bob!b@host NOTICE goose :\x01VERSION old\x01`);
    irc.sendRaw(":bob!b@host PRIVMSG #rust :done");
    await until(() => texts("#rust").includes("done"));
    expect(texts("*status").some((t) => t.includes("VERSION old"))).toBe(false);
  });

  test("a CTCP reply nobody asked for shows in *status", async () => {
    irc.say("bob", "goose", "surprise", { notice: true, ctcp: "VERSION" });
    await until(() => texts("*status").includes("bob: VERSION surprise"));
    expect(texts("#rust")).not.toContain("bob: VERSION surprise");
  });

  test("closing a server forgets its /ping: a reply after it comes back was not asked for", async () => {
    const sent = irc.waitFor((l) => l.command === "PRIVMSG" && l.params[0] === "bob");
    m.handleInput("/ping bob");
    const ping = (await sent).params[1]!;
    m.closeServer("alpha");
    // The same server, brought back in this run (see reopenServer).
    const joined = irc.waitFor((l) => l.command === "JOIN");
    m.handleInput(`/connect -notls 127.0.0.1 ${irc.port}`);
    await joined;
    irc.sendRaw(`:bob!b@host NOTICE goose :${ping}`);
    irc.sendRaw(":bob!b@host PRIVMSG #rust :done");
    await until(() => texts("#rust").includes("done"));
    const all = server().bufferOrder.flatMap((name) => texts(name).map((t) => `${name} ${t}`));
    expect(all.filter((t) => t.includes(" bob: "))).toEqual([`*status bob: ${ping.slice(1, -1)}`]);
  });

  test("/me still sends an action", async () => {
    const sent = irc.waitFor((l) => l.command === "PRIVMSG");
    m.handleInput("/me waves");
    expect((await sent).raw).toBe("PRIVMSG #rust :\x01ACTION waves\x01");
  });
});

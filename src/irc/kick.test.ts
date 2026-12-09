import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { reloadWith, testConfigPath } from "./testReload.ts";
import { findBuffer } from "./buffers.ts";
import { at } from "../testFixtures.ts";

/** Being kicked: the channel stays open, dimmed, until you /join it again or close it. */

let irc: FakeIrcd;
let m: IrcManager;
let configPath: string;

const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
const rust = () => findBuffer(server(), "#rust");
const texts = (buffer: string) => findBuffer(server(), buffer)?.messages.map((x) => x.text) ?? [];
const inChannel = (channel: string) => irc.channelList()[channel]?.some((n) => n.endsWith("goose")) === true;

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "alpha" });
  configPath = testConfigPath();
  m = new IrcManager({ configPath });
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
  await until(() => inChannel("#honk") && inChannel("#rust") && Boolean(rust()));
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

/** op kicks goose from #rust, and honk has handled it. */
async function kicked(reason = "spam"): Promise<void> {
  irc.kick("op", "#rust", "goose", reason);
  await until(() => rust()?.kicked === true);
}

test("a kick keeps the channel open, on screen, with the kick as a mention, and nothing in *status", async () => {
  m.setActive("alpha", "#rust");
  const status = texts(STATUS_BUFFER).length;
  await kicked();
  expect(m.getSnapshot().active).toEqual(at("alpha", "#rust"));
  const line = rust()!.messages.at(-1)!;
  expect(line.text).toBe("op kicked you from #rust (spam)");
  // The notification's title names who kicked you.
  expect(line.from).toBe("op");
  expect(line.isMention).toBe(true);
  expect(texts(STATUS_BUFFER).length).toBe(status);
});

test("a kicked channel has an empty user list", async () => {
  await until(() => (rust()?.users.length ?? 0) > 0);
  await kicked();
  await until(() => rust()!.users.length === 0);
});

const REFUSED = "You are not in #rust. Type /join to rejoin.";

test("text typed in a kicked channel is not sent, and honk says why", async () => {
  m.setActive("alpha", "#rust");
  await kicked();
  const first = irc.waitFor((l) => l.command === "PRIVMSG");
  m.handleInput("are you still there?");
  m.runCommandOn("alpha", "/msg #honk marker");
  expect((await first).params).toEqual(["#honk", "marker"]);
  await until(() => texts("#rust").includes(REFUSED));
  expect(texts("#rust")).not.toContain("are you still there?");
});

test("/me in a kicked channel is not sent either", async () => {
  m.setActive("alpha", "#rust");
  await kicked();
  const first = irc.waitFor((l) => l.command === "PRIVMSG");
  m.handleInput("/me waves");
  m.runCommandOn("alpha", "/msg #honk marker");
  expect((await first).params).toEqual(["#honk", "marker"]);
  await until(() => texts("#rust").filter((t) => t === REFUSED).length === 1);
});

test("/join with no channel, in a kicked channel, rejoins it in the same buffer", async () => {
  m.setActive("alpha", "#rust");
  await kicked();
  m.handleInput("/join");
  await until(() => inChannel("#rust") && rust()?.kicked !== true);
  await until(() => texts("#rust").at(-1) === "You joined #rust");
  expect(texts("#rust")).toContain("op kicked you from #rust (spam)");
});

test("/join with no channel rejoins a kicked channel with its key", async () => {
  await kickedFromLocked();
  const join = irc.waitFor((l) => l.command === "JOIN");
  m.handleInput("/join");
  expect((await join).params).toEqual(["#locked", "sekrit"]);
  await until(() => inChannel("#locked") && findBuffer(server(), "#locked")?.kicked !== true);
});

test("a JOIN of yours that honk did not ask for (another client, SAJOIN) brings the channel back", async () => {
  await kicked();
  irc.sendRaw(":goose!u@h JOIN #rust");
  await until(() => rust()?.kicked !== true);
});

test("a reconnect does not rejoin a kicked channel, even one from the config", async () => {
  await kicked();
  m.disconnectServer("alpha");
  await until(() => !inChannel("#honk"));
  await m.connectServer("alpha");
  await until(() => server().status === "connected" && inChannel("#honk"));
  // A JOIN of #rust would come before this marker.
  const marker = irc.waitFor((l) => l.command === "PRIVMSG");
  m.runCommandOn("alpha", "/msg #honk marker");
  await marker;
  expect(inChannel("#rust")).toBe(false);
  expect(rust()?.kicked).toBe(true);
});

test("closing a kicked channel sends no PART", async () => {
  await kicked();
  const first = irc.waitFor((l) => l.command === "PART" || l.command === "PRIVMSG");
  m.runCommandOn("alpha", "/close #rust");
  m.runCommandOn("alpha", "/msg #honk marker");
  expect((await first).command).toBe("PRIVMSG");
  expect(rust()).toBeUndefined();
});

test("a kick from a channel you are not looking at marks its row as a mention", async () => {
  m.setActive("alpha", "#honk");
  await kicked();
  expect(rust()!.hasMention).toBe(true);
});

test("/join then a close at once, before the JOIN answers, leaves you out of the channel", async () => {
  await kicked();
  m.setActive("alpha", "#rust");
  m.handleInput("/join");
  m.runCommandOn("alpha", "/close #rust");
  const marker = irc.waitFor((l) => l.command === "PRIVMSG");
  m.runCommandOn("alpha", "/msg #honk marker");
  await marker;
  await until(() => !inChannel("#rust"));
  irc.say("alice", "#honk", "after");
  await until(() => texts("#honk").includes("after"));
  expect(rust()).toBeUndefined();
});

/** Joins #locked with its key, and gets kicked from it. */
async function kickedFromLocked(): Promise<void> {
  irc.setKey("#locked", "sekrit");
  m.handleInput("/join #locked sekrit");
  await until(() => Boolean(findBuffer(server(), "#locked")) && inChannel("#locked"));
  m.setActive("alpha", "#locked");
  irc.kick("op", "#locked", "goose");
  await until(() => findBuffer(server(), "#locked")?.kicked === true);
}

test("/join #locked, named, rejoins a kicked channel with its key too", async () => {
  await kickedFromLocked();
  const join = irc.waitFor((l) => l.command === "JOIN");
  m.handleInput("/join #locked");
  expect((await join).params).toEqual(["#locked", "sekrit"]);
});

test("a kicked channel keeps its key when honk makes a new connection for a changed config", async () => {
  await kickedFromLocked();
  // A new realname changes the login, so honk makes a new connection.
  const rejoined = irc.waitFor((l) => l.command === "JOIN" && l.params[0]?.split(",").includes("#honk") === true);
  expect(reloadWith(m, configPath, [{ ...server().config, realname: "goose again" }])).toBe(`Reloaded ${configPath}: reconnected alpha.`);
  await rejoined;
  const join = irc.waitFor((l) => l.command === "JOIN" && l.params[0] === "#locked");
  m.setActive("alpha", "#locked");
  m.handleInput("/join");
  expect((await join).params).toEqual(["#locked", "sekrit"]);
});

test("a kick from a channel you closed says so in *status", async () => {
  irc.ignorePart("#rust");
  m.runCommandOn("alpha", "/close #rust");
  irc.kick("op", "#rust", "goose", "spam");
  await until(() => texts(STATUS_BUFFER).includes("op kicked you from #rust (spam)"));
  expect(rust()).toBeUndefined();
});

test("/msg to a kicked channel from another buffer is not sent either", async () => {
  m.setActive("alpha", "#honk");
  await kicked();
  const first = irc.waitFor((l) => l.command === "PRIVMSG");
  m.handleInput("/msg #rust sneaky");
  m.runCommandOn("alpha", "/msg #honk marker");
  expect((await first).params).toEqual(["#honk", "marker"]);
  await until(() => texts("#rust").includes(REFUSED));
});

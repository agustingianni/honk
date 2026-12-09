import { afterEach, beforeEach, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { DEFAULT_LOG_SETTINGS, type Log, openLog } from "../log/log.ts";
import { tempDir } from "../testTempDir.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { findBuffer } from "./buffers.ts";

/** /knock, /oper, /setname and /join 0 against fakeircd (#374): what goes out, and what shows. */

let irc: FakeIrcd;
let m: IrcManager;
let other: IrcManager | undefined;
let log: Log;
let dir: string;

const server = (manager = m) => manager.getSnapshot().servers.find((s) => s.id === "alpha")!;
const texts = (name: string, manager = m) => findBuffer(server(manager), name)?.messages.map((x) => x.text) ?? [];
const users = (name: string) => findBuffer(server(), name)?.users.map((u) => u.prefix + u.nick) ?? [];
const sentLines = (command: string) => irc.received.filter((l) => l.command === command).map((l) => l.raw);

/** A manager logged in as `nick` on fakeircd, in `channels`. */
async function connect(nick: string, channels: string[], withLog?: Log): Promise<IrcManager> {
  const manager = new IrcManager(withLog ? { log: withLog } : {});
  manager.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: false, nick, channels, autoConnect: false });
  await manager.connectServer("alpha");
  return manager;
}

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "alpha" });
  dir = tempDir("oper");
  const opened = openLog(join(dir, "logs.db"), DEFAULT_LOG_SETTINGS);
  if (!opened.log) throw new Error("log did not open");
  log = opened.log;
  m = await connect("goose", ["#rust", "#go"], log);
  await until(() => users("#rust").includes("goose") && users("#go").includes("goose"));
  m.setActive("alpha", "#rust");
});

afterEach(async () => {
  m.disconnectAll();
  other?.disconnectAll();
  other = undefined;
  log.close();
  await irc.stop();
});

/** Runs `line` in the buffer on screen and waits until it shows `shown`. */
async function runUntil(line: string, buffer: string, shown: string): Promise<void> {
  m.handleInput(line);
  await until(() => texts(buffer).includes(shown));
}

test("/knock: the knocker sees it was delivered, and an op of the channel sees who knocked", async () => {
  irc.op("#rust", "goose");
  await until(() => users("#rust").includes("@goose"));
  other = await connect("gander", []);
  // Not only "connected", which comes at 001: /knock waits for the 005 that offers KNOCK.
  // It also names the network, and a slow machine can take a moment between the two.
  await until(() => server(other).networkName === "alpha");
  other.setActive("alpha", STATUS_BUFFER);
  other.handleInput("/knock #rust please let me in");
  await until(() => texts(STATUS_BUFFER, other).includes("Your knock on #rust was delivered to its operators."));
  await until(() => texts("#rust").includes("gander asks to join #rust.\nTo let them in, type:\n  /invite gander #rust"));
  expect(sentLines("KNOCK")).toEqual(["KNOCK #rust :please let me in"]);

  await runUntil("/knock #rust", "#rust", "You are already in #rust.");

  // InspIRCd puts the message of the knock in the text of 710.
  irc.sendRaw(":fake.irc 710 goose #rust swan!s@fake.host :is KNOCKing: hello there");
  await until(() => texts("#rust").includes("swan asks to join #rust (is KNOCKing: hello there).\nTo let them in, type:\n  /invite swan #rust"));
});

test("/knock on a server without KNOCK says so and sends nothing", async () => {
  m.disconnectAll();
  irc.knock = false;
  m = await connect("goose", ["#rust"], log);
  await until(() => users("#rust").includes("goose"));
  m.setActive("alpha", "#rust");
  await runUntil("/knock #secret", "#rust", "alpha does not offer KNOCK.\nTo send it anyway, type:\n  /raw KNOCK #secret");
  expect(sentLines("KNOCK")).toEqual([]);
});

test("/oper shows the server's answer where you are, and its password never reaches the Log", async () => {
  await runUntil("/oper admin wrong", "#rust", "The password is wrong.");
  await runUntil("/oper nobody correct horse", "#rust", "You can't become an IRC operator: No appropriate operator blocks were found for your host.");
  await runUntil("/oper admin correct horse", "#rust", "You are now an IRC operator.");
  expect(sentLines("OPER")).toEqual(["OPER admin wrong", "OPER nobody :correct horse", "OPER admin :correct horse"]);
  // Something after it that the Log keeps, so the Log has written what came before.
  irc.say("alice", "#rust", "flush");
  await until(() => texts("#rust").includes("flush"));
  log.close();
  for (const file of readdirSync(dir)) {
    expect(readFileSync(join(dir, file)).includes("correct horse"), file).toBe(false);
  }
  log = openLog(join(dir, "logs.db"), DEFAULT_LOG_SETTINGS).log!;
});

test("/setname shows your new real name, or the server's FAIL", async () => {
  await runUntil("/setname Goose the Bird", "#rust", "Your real name is now Goose the Bird.");
  await runUntil(`/setname ${"x".repeat(60)}`, "#rust", "Could not change your real name: Realname is not valid.");
  expect(sentLines("SETNAME")).toEqual(["SETNAME :Goose the Bird", `SETNAME ${"x".repeat(60)}`]);
});

test("the SETNAME soju sends at login shows nothing, and later ones show when the name changes", async () => {
  // soju's name, not the "goose" honk sent in USER.
  irc.loginRealname = "Goose Prime";
  m.disconnectAll();
  await m.connectServer("alpha");
  await until(() => users("#rust").includes("goose"));
  m.setActive("alpha", "#rust");
  irc.sendRaw(":goose!goose@host SETNAME :Goose Prime");
  irc.sendRaw(":goose!goose@host SETNAME :Goose the Bird");
  irc.sendRaw(":goose!goose@host SETNAME :Goose the Bird");
  irc.sendRaw(":goose!goose@host SETNAME :Goose");
  await until(() => texts("#rust").includes("Your real name is now Goose."));
  const shown = [...texts("#rust"), ...texts(STATUS_BUFFER)].filter((t) => t.startsWith("Your real name"));
  expect(shown).toEqual(["Your real name is now Goose the Bird.", "Your real name is now Goose."]);
});

test("/setname shows its answer even when the name stays the same, also after a reconnect", async () => {
  const shown = () => texts("#rust").filter((t) => t === "Your real name is now goose.").length;
  m.handleInput("/setname goose");
  await until(() => shown() === 1);
  m.disconnectAll();
  await m.connectServer("alpha");
  await until(() => users("#rust").includes("goose"));
  m.setActive("alpha", "#rust");
  m.handleInput("/setname goose");
  await until(() => shown() === 2);
});

test("/join 0 sends nothing until you confirm, then JOIN 0 closes every channel", async () => {
  await runUntil("/join 0", "#rust", "Leave all 2 channels on alpha? Type /join 0 again to leave.");
  expect(sentLines("JOIN").filter((l) => l === "JOIN 0")).toEqual([]);
  expect(findBuffer(server(), "#rust")).toBeDefined();
  m.handleInput("/join 0");
  await until(() => !findBuffer(server(), "#rust") && !findBuffer(server(), "#go"));
  expect(sentLines("JOIN").filter((l) => l === "JOIN 0")).toEqual(["JOIN 0"]);
  expect(texts(STATUS_BUFFER)).not.toContain("#0");

  // Left, as with /part: a reconnect does not join the config's channels again.
  m.disconnectAll();
  await m.connectServer("alpha");
  await until(() => server().status === "connected");
  irc.say("alice", "goose", "after");
  await until(() => texts("alice").includes("after"));
  expect(sentLines("JOIN").filter((l) => l !== "JOIN 0")).toEqual(["JOIN #rust,#go"]);
});

test("/join 0 on a server that sends no PART changes nothing", async () => {
  irc.ignorePart("#rust");
  await runUntil("/join 0", "#rust", "Leave all 2 channels on alpha? Type /join 0 again to leave.");
  m.handleInput("/join 0");
  await until(() => !findBuffer(server(), "#go"));
  expect(findBuffer(server(), "#rust")).toBeDefined();
  m.disconnectAll();
  await m.connectServer("alpha");
  await until(() => sentLines("JOIN").filter((l) => l === "JOIN #rust").length === 1);
});

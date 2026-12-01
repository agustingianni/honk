import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { DEFAULT_LOG_SETTINGS, type Log, openLog } from "../log/log.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";

/** /knock, /oper, /setname and /join 0 against fakeircd (#374): what goes out, and what shows. */

let irc: FakeIrcd;
let m: IrcManager;
let other: IrcManager | undefined;
let log: Log;
let dir: string;

const server = (manager = m) => manager.getSnapshot().servers.find((s) => s.id === "alpha")!;
const texts = (name: string, manager = m) => server(manager).buffers[name]?.messages.map((x) => x.text) ?? [];
const users = (name: string) => server().buffers[name]?.users.map((u) => u.prefix + u.nick) ?? [];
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
  dir = mkdtempSync(join(tmpdir(), "honk-oper-"));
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
  rmSync(dir, { recursive: true, force: true });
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
  await until(() => server(other).status === "connected");
  other.setActive("alpha", STATUS_BUFFER);
  other.handleInput("/knock #rust please let me in");
  await until(() => texts(STATUS_BUFFER, other).includes("Your knock on #rust was delivered to its operators."));
  await until(() => texts("#rust").includes("gander asks to join #rust. Type /invite gander #rust to let them in."));
  expect(sentLines("KNOCK")).toEqual(["KNOCK #rust :please let me in"]);

  await runUntil("/knock #rust", "#rust", "You are already in #rust.");
});

test("/knock on a server without KNOCK says so and sends nothing", async () => {
  m.disconnectAll();
  irc.knock = false;
  m = await connect("goose", ["#rust"], log);
  await until(() => users("#rust").includes("goose"));
  m.setActive("alpha", "#rust");
  await runUntil("/knock #secret", "#rust", "alpha does not offer KNOCK. To send it anyway, type /raw KNOCK #secret.");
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

test("/join 0 sends nothing until you confirm, then JOIN 0 closes every channel", async () => {
  await runUntil("/join 0", "#rust", "Leave all 2 channels on alpha? Type /join 0 again to leave.");
  expect(sentLines("JOIN").filter((l) => l === "JOIN 0")).toEqual([]);
  expect(server().buffers["#rust"]).toBeDefined();
  m.handleInput("/join 0");
  await until(() => !server().buffers["#rust"] && !server().buffers["#go"]);
  expect(sentLines("JOIN").filter((l) => l === "JOIN 0")).toEqual(["JOIN 0"]);
  expect(texts(STATUS_BUFFER)).not.toContain("#0");
});

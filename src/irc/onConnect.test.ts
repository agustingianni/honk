/**
 * The "onConnect" commands of a server (#363): honk runs them after each login, before
 * it joins the channels, and a password in them reaches neither the screen nor the Log.
 */

import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { FAST_RECONNECT, until } from "../../dev/fakeircd/testing.ts";
import { DEFAULT_LOG_SETTINGS, type Log, openLog } from "../log/log.ts";
import { tempDir } from "../testTempDir.ts";
import { IrcManager } from "./manager.ts";
import type { ServerConfig } from "../types.ts";
import { STATUS_BUFFER } from "./names.ts";
import { findBuffer } from "./buffers.ts";
import { at } from "../testFixtures.ts";

let irc: FakeIrcd;
let m: IrcManager;
let log: Log;
let logPath: string;

const PASSWORD = "correct-horse-7351";

const server = () => m.getSnapshot().servers.find((s) => s.id === "lab")!;
const texts = (buffer: string = STATUS_BUFFER) => findBuffer(server(), buffer)?.messages.map((x) => x.text) ?? [];
/** The commands honk sent after its login, without the PINGs and the PONGs. */
const afterLogin = () =>
  irc.received
    .map((l) => l.raw)
    .filter((raw) => !/^(CAP|NICK|USER|PING|PONG|WHO|MODE #)/.test(raw));

/** Connects to `irc` as goose, with these onConnect commands and the channel #honk, and `more` config. */
async function connect(onConnect: string[], more: Partial<ServerConfig> = {}): Promise<void> {
  m.addServer({
    id: "lab",
    name: "lab",
    host: "127.0.0.1",
    port: irc.port,
    tls: false,
    nick: "goose",
    channels: ["#honk"],
    onConnect,
    autoConnect: false,
    ...more,
  });
  await m.connectServer("lab");
  // The join waits for the whole list, a /delay of 1 s too: room for a slow machine.
  await until(() => (findBuffer(server(), "#honk")?.users.length ?? 0) > 0, 10_000);
}

/**
 * The server drops honk, and forgets what honk sent. Waits for the new connection and
 * then for `done`.
 */
async function reconnect(done: () => boolean): Promise<void> {
  const before = irc.clientList().map((c) => c.id);
  irc.received.length = 0;
  irc.drop();
  // `done` may wait for a /delay of 1 s, after the reconnect: room for a slow machine.
  await until(() => irc.clientList().some((c) => !before.includes(c.id)) && done(), 10_000);
}

/** Everything honk wrote to the Log's files. */
function logged(): string {
  log.flush();
  return [logPath, `${logPath}-wal`].filter(existsSync).map((p) => readFileSync(p).toString("latin1")).join("\n");
}

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "lab" });
  logPath = join(tempDir("onconnect"), "logs.db");
  log = openLog(logPath, DEFAULT_LOG_SETTINGS).log!;
  m = new IrcManager({ log, protocol: FAST_RECONNECT });
});

afterEach(async () => {
  m.disconnectAll();
  log.close();
  await irc.stop();
});

test("the commands go out in order after the login, before the JOIN", async () => {
  await connect(["/raw MODE goose +x", "/msg bot hi"]);
  expect(afterLogin().slice(0, 3)).toEqual(["MODE goose +x", "PRIVMSG bot hi", "JOIN #honk"]);
});

test("they run again after a reconnect, before the JOIN again", async () => {
  await connect(["/raw MODE goose +x"]);
  await reconnect(() => afterLogin().includes("JOIN #honk"));
  expect(afterLogin().slice(0, 2)).toEqual(["MODE goose +x", "JOIN #honk"]);
});

test("a line that fails says so in *status, and the next one still runs", async () => {
  await connect(["/frobnicate", "/raw MODE goose +x"]);
  expect(afterLogin().slice(0, 2)).toEqual(["MODE goose +x", "JOIN #honk"]);
  expect(texts()).toContain("/frobnicate is not a command. Type /help to list the commands.");
});

test("on a reconnect you stay where you are: a /msg opens its DM, an error goes to *status", async () => {
  await connect(["/msg bot hi", "/join #rust", "/frobnicate"]);
  m.setActive("lab", "#honk");
  await reconnect(() => texts().filter((t) => t.startsWith("/frobnicate")).length === 2);
  await until(() => (findBuffer(server(), "#rust")?.users.length ?? 0) > 0);
  expect(m.getSnapshot().active).toEqual(at("lab", "#honk"));
  expect(findBuffer(server(), "bot")).toBeDefined();
  expect(texts("#honk").join("\n")).not.toContain("frobnicate");
});

test("a password in the lines reaches neither the Log nor *status", async () => {
  // A NickServ on the server: the line to it is delivered, so the Log keeps it.
  irc.join("NickServ", "#services");
  await connect([
    `/oper goose ${PASSWORD}`,
    `/msg NickServ IDENTIFY goose ${PASSWORD}`,
    `/raw PRIVMSG NickServ :IDENTIFY goose ${PASSWORD}`,
    `/raw PASS ${PASSWORD}`,
    `/frobnicate ${PASSWORD}`,
  ]);
  await until(() => irc.received.filter((l) => l.raw.includes(PASSWORD)).length === 4);
  await until(() => texts().some((t) => t.startsWith("You can't become an IRC operator")));
  expect(texts().join("\n")).not.toContain(PASSWORD);
  // The DM keeps the line as a typed /msg does: the password hidden (see hidePasswords).
  await until(() => logged().includes("IDENTIFY (hidden)"));
  expect(logged().includes(PASSWORD)).toBe(false);
});

test("a /msg shows once: its echo still matches after the server's CASEMAPPING arrives", async () => {
  irc.join("bot", "#bots");
  await connect(["/msg bot hi"]);
  await until(() => findBuffer(server(), "bot")?.messages.some((x) => x.text === "hi" && x.delivery === undefined) ?? false);
  await irc.synced();
  expect(texts("bot").filter((t) => t === "hi")).toEqual(["hi"]);
});

test("the lines leave your question of /join 0 alone: the next /join 0 you type leaves", async () => {
  await connect(["/raw MODE goose +x"]);
  m.setActive("lab", STATUS_BUFFER);
  m.handleInput("/join 0");
  await Bun.sleep(0);
  expect(texts()).toContain("Leave #honk on lab? Type /join 0 again to leave.");
  // honk's own view of #honk, not the server's: honk must know it is back in the
  // channel before the next /join 0, or it answers that you are in no channel.
  await reconnect(() => (findBuffer(server(), "#honk")?.users.length ?? 0) > 0);
  m.handleInput("/join 0");
  await until(() => irc.received.some((l) => l.command === "PART" || (l.command === "JOIN" && l.params[0] === "0")));
});

test("a /join 0 in the lines leaves nothing, and says that it needs you to confirm it", async () => {
  await connect(["/join 0"]);
  expect(texts()).toContain("/join 0 asks you first, so it does not run from onConnect.");
  m.setActive("lab", STATUS_BUFFER);
  m.handleInput("/join 0");
  await Bun.sleep(0);
  expect(texts()).toContain("Leave #honk on lab? Type /join 0 again to leave.");
  expect(irc.received.some((l) => l.command === "PART" || (l.command === "JOIN" && l.params[0] === "0"))).toBe(false);
});

test("/delay pauses the lines after it, and the channels wait for the last line", async () => {
  void connect(["/raw MODE goose +x", "/delay 1", "/msg bot hi"]);
  await until(() => afterLogin().includes("MODE goose +x"));
  await Bun.sleep(100);
  expect(afterLogin()).not.toContain("PRIVMSG bot hi");
  expect(afterLogin()).not.toContain("JOIN #honk");
  await until(() => afterLogin().includes("JOIN #honk"), 10_000);
  expect(afterLogin().slice(0, 3)).toEqual(["MODE goose +x", "PRIVMSG bot hi", "JOIN #honk"]);
  expect(texts().join("\n")).not.toContain("delay");
});

test("after a reconnect, the Session's own rejoin waits for the /delay too", async () => {
  await connect(["/raw MODE goose +x", "/delay 1", "/msg bot hi"]);
  await reconnect(() => afterLogin().includes("MODE goose +x"));
  await Bun.sleep(100);
  expect(afterLogin()).not.toContain("JOIN #honk");
  await until(() => afterLogin().includes("JOIN #honk"), 10_000);
  expect(afterLogin().slice(0, 3)).toEqual(["MODE goose +x", "PRIVMSG bot hi", "JOIN #honk"]);
});

test("a disconnect during a /delay stops the rest of the list", async () => {
  void connect(["/raw MODE goose +x", "/delay 1", "/msg bot hi"]);
  await until(() => afterLogin().includes("MODE goose +x"));
  m.disconnectServer("lab");
  await Bun.sleep(3000);
  expect(afterLogin()).not.toContain("PRIVMSG bot hi");
  // Not even tried: the /msg would say "Not connected to lab".
  expect(texts().join("\n")).not.toContain("Not connected");
});

test("a drop during a /delay stops the rest: the new connection runs the list once", async () => {
  void connect(["/raw MODE goose +x", "/delay 1", "/msg bot hi"]);
  await until(() => afterLogin().includes("MODE goose +x"));
  await reconnect(() => afterLogin().includes("JOIN #honk"));
  await Bun.sleep(100);
  // reconnect() forgot what the first connection sent: this is the new one's only line.
  expect(afterLogin().filter((raw) => raw === "PRIVMSG bot hi")).toEqual(["PRIVMSG bot hi"]);
});

test("a /delay you type is refused: it works only in onConnect", async () => {
  await connect([]);
  m.setActive("lab", STATUS_BUFFER);
  expect(m.handleInput("/delay 2")).toBe("refused");
  await Bun.sleep(0);
  expect(texts().at(-1)).toBe('/delay works only in a server\'s "onConnect" list in the config file, such as "/delay 2".');
});

test("$nick is the nick honk logged in with: an altNick when goose is taken, also after a /delay", async () => {
  irc.refusedNicks.set("goose", "433");
  await connect(["/raw MODE $nick +x", "/delay 0.01", "/raw MODE $nick +v"], { altNicks: ["goose_"] });
  expect(afterLogin().slice(0, 3)).toEqual(["MODE goose_ +x", "MODE goose_ +v", "JOIN #honk"]);
});

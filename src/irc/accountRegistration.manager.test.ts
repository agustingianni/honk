/**
 * /register and /verify against a FakeIrcd that offers draft/account-registration
 * (#380): the account is made, the login is kept for a reconnect, and the password
 * reaches neither the screen, the Log nor the trace.
 */

import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { FAST_RECONNECT, until } from "../../dev/fakeircd/testing.ts";
import { DEFAULT_LOG_SETTINGS, type Log, openLog } from "../log/log.ts";
import { tempDir } from "../testTempDir.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { findBuffer } from "./buffers.ts";

const PASSWORD = "correct-horse-7351";

let irc: FakeIrcd;
let m: IrcManager;
let log: Log;
let logPath: string;
let trace: string[];

const server = () => m.getSnapshot().servers.find((s) => s.id === "lab")!;
const texts = (buffer = STATUS_BUFFER) => findBuffer(server(), buffer)?.messages.map((x) => x.text) ?? [];
/** Waits for the snapshot, which the manager updates in a microtask. */
const settle = () => Bun.sleep(0);
const sent = (command: string) => irc.received.filter((l) => l.command === command).map((l) => l.params);

/** Connects to `irc` as goose, with the cap value `capValue`; null offers no cap. */
async function connect(capValue: string | null): Promise<void> {
  irc.accountRegistration = capValue;
  m.addServer({ id: "lab", name: "lab", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", autoConnect: false });
  await m.connectServer("lab");
  await until(() => server().status === "connected");
  m.setActive("lab", STATUS_BUFFER);
}

/** Everything honk wrote down: the Log's files and the trace. */
function written(): string {
  log.flush();
  const files = [logPath, `${logPath}-wal`].filter(existsSync).map((p) => readFileSync(p).toString("latin1"));
  return [...files, ...trace].join("\n");
}

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "lab" });
  logPath = join(tempDir("register"), "logs.db");
  log = openLog(logPath, DEFAULT_LOG_SETTINGS).log!;
  trace = [];
  m = new IrcManager({ log, protocol: { ...FAST_RECONNECT, trace: (t) => void trace.push(t.text) } });
});

afterEach(async () => {
  m.disconnectAll();
  log.close();
  await irc.stop();
});

test("a /register typed before the 005 lines keeps its password, when they change the casemapping", async () => {
  // The test sends the 005 itself, between REGISTER and its answer.
  irc.sendIsupport = false;
  await connect("email-required");
  m.handleInput(`/register goose@example.org ${PASSWORD}`);
  // Sent before fakeircd reads the REGISTER, so honk gets it before the answer.
  irc.sendRaw(":fake.server 005 $NICK CASEMAPPING=ascii :are supported by this server");
  await until(() => texts().some((t) => t.startsWith("When you have the code")));
  m.handleInput("/verify goose 39281");
  await until(() => texts().includes("Logged in to the account goose."));
  expect(texts()).toContain("Until honk quits, it logs in as goose each time it reconnects to lab.");
});

test("REGISTER then VERIFY makes the account; a reconnect logs in to it with SASL", async () => {
  await connect("email-required");
  m.handleInput(`/register goose@example.org ${PASSWORD}`);
  await until(() => texts().some((t) => t.startsWith("When you have the code")));
  expect(sent("REGISTER")).toEqual([["*", "goose@example.org", PASSWORD]]);
  m.handleInput("/verify goose 39281");
  await until(() => texts().some((t) => t.startsWith("Until honk quits")));
  expect(texts().slice(-6)).toEqual([
    "The account goose waits for a code: Account created, pending verification; verification code has been sent to goose@example.org.",
    "When you have the code, type /verify goose <code>",
    "Verified the account goose: Account successfully registered.",
    "Until honk quits, it logs in as goose each time it reconnects to lab.",
    "Type /save to log in at every start.",
    "Logged in to the account goose.",
  ]);

  // The server drops us: the next attempt logs in with SASL PLAIN, with the new password.
  const [first] = irc.clientList();
  irc.drop();
  await until(() => irc.clientList().some((c) => c.id !== first!.id && c.account === "goose"));
  expect(sent("AUTHENTICATE")).toEqual([["PLAIN"], [btoa(`\0goose\0${PASSWORD}`)]]);
  expect(texts().join("\n")).not.toContain(PASSWORD);
  expect(written()).not.toContain(PASSWORD);
  expect(written()).not.toContain("39281");
  expect(trace).toContain("REGISTER * goose@example.org <hidden>");
});

test("REGISTER without an email makes the account at once", async () => {
  await connect("");
  m.handleInput(`/register * ${PASSWORD}`);
  await until(() => texts().some((t) => t.startsWith("Until honk quits")));
  expect(texts()).toContain("Registered the account goose: Account successfully registered.");
  expect(server().config).toMatchObject({ username: "goose", password: PASSWORD, authMethod: "sasl" });
  expect(written()).not.toContain(PASSWORD);
});

test("a FAIL REGISTER shows the server's description, and keeps no login", async () => {
  await connect("");
  m.handleInput("/register * weak");
  await until(() => texts().some((t) => t.startsWith("Could not register")));
  expect(texts().at(-1)).toBe("Could not register the account: Password is too weak.");
  expect(server().config.password).toBeUndefined();
  m.handleInput("/verify goose 1");
  await until(() => texts().some((t) => t.startsWith("Could not verify")));
  expect(texts().at(-1)).toBe("Could not verify the account: Invalid or expired code.");
});

test("email-required without an email, or a server without the cap, sends nothing", async () => {
  await connect("email-required");
  m.handleInput(`/register * ${PASSWORD}`);
  await settle();
  expect(texts().at(-1)).toBe("This server needs an email address: /register <email> <password>");
  m.disconnectAll();
  await until(() => server().status === "disconnected");
  irc.accountRegistration = null;
  await m.connectServer("lab");
  await until(() => server().status === "connected");
  m.handleInput(`/register goose@example.org ${PASSWORD}`);
  await settle();
  expect(texts().at(-1)).toBe("lab does not let honk create an account. Its NickServ may: /msg NickServ HELP REGISTER");
  expect(sent("REGISTER")).toEqual([]);
  expect(texts().join("\n")).not.toContain(PASSWORD);
});

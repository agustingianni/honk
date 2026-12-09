import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { FAST_RECONNECT, until } from "../../dev/fakeircd/testing.ts";
import { DEFAULT_LOG_SETTINGS, type Log, openLog } from "../log/log.ts";
import { tempDir } from "../testTempDir.ts";
import type { ServerConfig } from "../types.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { findBuffer } from "./buffers.ts";

/** "passwordCommand" and "serverPasswordCommand": the password comes from a command at each connect (#429). */

let irc: FakeIrcd | undefined;
let m: IrcManager | undefined;
let log: Log | undefined;
let logPath: string;
let trace: string[];

afterEach(async () => {
  m?.disconnectAll();
  log?.close();
  await irc?.stop();
});

/** Starts a FakeIrcd with the account goose, password "correct horse", and connects to it with `server`. */
async function connect(server: Partial<ServerConfig>): Promise<void> {
  irc = await FakeIrcd.start();
  irc.accounts.set("goose", { name: "goose", password: "correct horse", code: null });
  logPath = join(tempDir("password-command"), "logs.db");
  log = openLog(logPath, DEFAULT_LOG_SETTINGS).log!;
  trace = [];
  m = new IrcManager({ log, protocol: { ...FAST_RECONNECT, trace: (t) => void trace.push(t.text) } });
  m.addServer({ id: "fake", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", authMethod: "sasl", ...server });
}

/** Everything honk wrote down: the Log's files and the trace. */
function written(): string {
  log!.flush();
  const files = [logPath, `${logPath}-wal`].filter(existsSync).map((p) => readFileSync(p).toString("latin1"));
  return [...files, ...trace].join("\n");
}

/** The texts of the server's *status. */
const status = () => findBuffer(m!.getSnapshot().servers.find((s) => s.id === "fake"), STATUS_BUFFER)?.messages.map((x) => x.text) ?? [];

test("honk logs in with the first line the command prints", async () => {
  await connect({ passwordCommand: ["printf", "correct horse\nurl: example.org\n"] });
  await until(() => irc!.clientList().some((c) => c.registered));
  expect(irc!.clientList()).toEqual([expect.objectContaining({ nick: "goose", account: "goose" })]);
});

test("a command that fails stops honk before it connects, and *status says why without the password", async () => {
  await connect({ passwordCommand: ["sh", "-c", "echo 'correct horse'; echo 'pass: correct horse is locked' >&2; exit 1"] });
  await until(() => status().some((t) => t.startsWith("Login failed")));
  expect(status().at(-1)).toBe(
    "Login failed: passwordCommand sh exited with code 1: pass: (hidden) is locked.\nhonk stopped reconnecting.\nCheck the command in your config. To run it again, type:\n  /connect",
  );
  expect(status().join("\n")).not.toContain("correct horse");
  expect(written()).not.toContain("correct horse");
  expect(irc!.clientList()).toEqual([]);
  expect(m!.getSnapshot().servers.find((s) => s.id === "fake")?.status).toBe("error");
});

test("serverPasswordCommand sends its output with PASS, and its error names it", async () => {
  await connect({ authMethod: undefined, serverPasswordCommand: ["printf", "letmein\n"] });
  const pass = await irc!.waitFor((l) => l.command === "PASS");
  expect(pass.params).toEqual(["letmein"]);
  m!.disconnectAll();
  log!.close();
  await irc!.stop();

  await connect({ authMethod: undefined, serverPasswordCommand: ["sh", "-c", "exit 3"] });
  await until(() => status().some((t) => t.startsWith("Login failed")));
  expect(status().at(-1)).toStartWith("Login failed: serverPasswordCommand sh exited with code 3.\n");
});

/**
 * A password command that reads the password from the file `secret`, and adds a line to
 * the file `runs` each time it runs. A YubiKey may need a touch for each run.
 */
function counted(password: string) {
  const dir = tempDir("password-command");
  const runs = join(dir, "runs");
  const secret = join(dir, "secret");
  writeFileSync(runs, "");
  writeFileSync(secret, `${password}\n`);
  return {
    command: ["sh", "-c", `echo run >> '${runs}'; cat '${secret}'`],
    runs: () => readFileSync(runs, "utf-8").split("\n").filter(Boolean).length,
    change: (next: string) => writeFileSync(secret, `${next}\n`),
  };
}

const loggedIn = () => irc!.clientList().some((c) => c.registered && c.account === "goose");

test("a reconnect by itself reuses the password, and a typed /connect runs the command again", async () => {
  const cmd = counted("correct horse");
  await connect({ passwordCommand: cmd.command });
  await until(loggedIn);
  irc!.drop();
  await until(() => irc!.clientList().length === 0);
  await until(loggedIn);
  expect(cmd.runs()).toBe(1);

  m!.runCommandOn("fake", "/connect");
  await until(() => cmd.runs() === 2);
  await until(loggedIn);
});

test("when the server refuses the kept password, honk runs the command again and logs in with the new one", async () => {
  const cmd = counted("correct horse");
  await connect({ passwordCommand: cmd.command });
  await until(loggedIn);
  // The password changed while honk ran, in the account and in the password manager.
  irc!.accounts.set("goose", { name: "goose", password: "battery staple", code: null });
  cmd.change("battery staple");
  irc!.drop();
  await until(() => irc!.clientList().length === 0);
  await until(loggedIn);
  expect(cmd.runs()).toBe(2);
  expect(status()).toContain("The server refused the password. It may have changed since honk read it: honk runs the password command again.");
  expect(status().join("\n")).not.toContain("battery staple");
  expect(written()).not.toContain("battery staple");
});

test("a wrong password just read from the command stops honk: it does not run the command again", async () => {
  const cmd = counted("wrong horse");
  await connect({ passwordCommand: cmd.command });
  await until(() => status().some((t) => t.startsWith("Login failed")));
  // "error" means honk planned no retry: a planned one shows as "reconnecting", with reconnectInfo.
  await until(() => m!.getSnapshot().servers.find((s) => s.id === "fake")?.status === "error");
  expect(cmd.runs()).toBe(1);
});

test("a password next to the command, from --password or /register, wins: the command does not run", async () => {
  await connect({ password: "correct horse", passwordCommand: ["sh", "-c", "exit 1"] });
  await until(() => irc!.clientList().some((c) => c.registered));
  expect(irc!.clientList()).toEqual([expect.objectContaining({ account: "goose" })]);
});

test("saslExternal needs no password: the command does not run", async () => {
  await connect({ authMethod: "saslExternal", passwordCommand: ["sh", "-c", "exit 1"] });
  // fakeircd fails EXTERNAL without a certificate: a Login failed, but not the command's.
  await until(() => status().some((t) => t.startsWith("Login failed")));
  expect(status().join("\n")).not.toContain("passwordCommand");
});

test("at start, the password commands of several servers run one after the other", async () => {
  const log = join(tempDir("password-command"), "log");
  const command = (name: string) => ["sh", "-c", `echo ${name} start >> '${log}'; sleep 0.2; echo ${name} end >> '${log}'; echo 'correct horse'`];
  await connect({ passwordCommand: command("a") });
  m!.addServer({ id: "second", host: "127.0.0.1", port: irc!.port, tls: false, nick: "gander", authMethod: "sasl", passwordCommand: command("b") });
  await until(() => irc!.clientList().filter((c) => c.registered).length === 2);
  expect(readFileSync(log, "utf-8")).toBe("a start\na end\nb start\nb end\n");
});

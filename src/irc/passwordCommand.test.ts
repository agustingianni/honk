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
const status = () => m!.getSnapshot().servers.find((s) => s.id === "fake")?.buffers[STATUS_BUFFER]?.messages.map((x) => x.text) ?? [];

test("honk logs in with the first line the command prints", async () => {
  await connect({ passwordCommand: ["printf", "correct horse\nurl: example.org\n"] });
  await until(() => irc!.clientList().some((c) => c.registered));
  expect(irc!.clientList()).toEqual([expect.objectContaining({ nick: "goose", account: "goose" })]);
});

test("a command that fails stops honk before it connects, and *status says why without the password", async () => {
  await connect({ passwordCommand: ["sh", "-c", "echo 'correct horse'; echo 'pass: correct horse is locked' >&2; exit 1"] });
  await until(() => status().some((t) => t.startsWith("Login failed")));
  expect(status().at(-1)).toBe(
    "Login failed: passwordCommand sh exited with code 1: pass: (hidden) is locked. honk stopped reconnecting. Fix the command in your config, then start honk again.",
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
  expect(status().at(-1)).toStartWith("Login failed: serverPasswordCommand sh exited with code 3. ");
});

test("a reconnect runs the command again", async () => {
  const runs = join(tempDir("password-command"), "runs");
  writeFileSync(runs, "");
  await connect({ passwordCommand: ["sh", "-c", `echo run >> '${runs}'; echo 'correct horse'`] });
  await until(() => irc!.clientList().some((c) => c.registered));
  irc!.drop();
  await until(() => readFileSync(runs, "utf-8") === "run\nrun\n" && irc!.clientList().some((c) => c.registered && c.account === "goose"));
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

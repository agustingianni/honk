/**
 * /echo on a real manager: the text shows in the buffer you are in, and goes neither to
 * the server nor into the Log.
 */

import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { DEFAULT_LOG_SETTINGS, type Log, openLog } from "../log/log.ts";
import { tempDir } from "../testTempDir.ts";
import { IrcManager } from "./manager.ts";
import { findBuffer } from "./buffers.ts";

let irc: FakeIrcd;
let m: IrcManager;
let log: Log;
let logPath: string;

const server = () => m.getSnapshot().servers.find((s) => s.id === "lab")!;
const texts = (buffer: string) => findBuffer(server(), buffer)?.messages.map((x) => x.text) ?? [];

/** The Log's files as text. */
function logged(): string {
  log.flush();
  return [logPath, `${logPath}-wal`].filter(existsSync).map((p) => readFileSync(p).toString("latin1")).join("\n");
}

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "lab" });
  logPath = join(tempDir("echo"), "logs.db");
  log = openLog(logPath, DEFAULT_LOG_SETTINGS).log!;
  m = new IrcManager({ log });
  m.addServer({ id: "lab", name: "lab", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#honk"], autoConnect: false });
  await m.connectServer("lab");
  await until(() => (findBuffer(server(), "#honk")?.users.length ?? 0) > 0);
  m.setActive("lab", "#honk");
});

afterEach(async () => {
  m.disconnectAll();
  log.close();
  await irc.stop();
});

test("the text shows in the channel you are in, and goes neither to the server nor into the Log", async () => {
  const before = irc.received.length;
  m.handleInput("/echo note-to-self-4821");
  await until(() => texts("#honk").includes("note-to-self-4821"));
  expect(findBuffer(server(), "#honk")!.messages.find((x) => x.text === "note-to-self-4821")!.kind).toBe("system");
  // A line you send would go out with its delivery check by now: send one, and wait for it.
  m.handleInput("after the echo");
  await until(() => logged().includes("after the echo"));
  expect(irc.received.slice(before).map((l) => l.raw).join("\n")).not.toContain("note-to-self");
  expect(logged().includes("note-to-self-4821")).toBe(false);
});

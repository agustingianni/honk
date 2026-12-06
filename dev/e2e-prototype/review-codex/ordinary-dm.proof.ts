// @ts-nocheck -- PROTOTYPE review proof, copied as it ran
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { FakeIrcd } from "/Users/goose/workspace/honk-e2e-proto/dev/fakeircd/server.ts";
import { until } from "/Users/goose/workspace/honk-e2e-proto/dev/fakeircd/testing.ts";
import { IrcManager } from "/Users/goose/workspace/honk-e2e-proto/src/irc/manager.ts";
import { parseWire } from "/Users/goose/workspace/honk-e2e-proto/src/irc/secureDm.prototype.ts";
import { DEFAULT_LOG_SETTINGS, openLog, type Log } from "/Users/goose/workspace/honk-e2e-proto/src/log/log.ts";

test("two managers verify, exchange a message and an action, and keep both out of each Log", async () => {
  const irc = await FakeIrcd.start();
  const runDir = mkdtempSync(join(import.meta.dir, "ordinary-dm-"));
  const managers: IrcManager[] = [];
  const logs: Log[] = [];
  const plainControl = "control message before secure mode";
  const message = "ordinary private message for this check";
  const action = "acknowledges the private message";
  const declined = "ordinary notice refused while protected";
  const afterClose = "ordinary message refused after peer closure";

  function peer(nick: string, other: string) {
    const path = join(runDir, nick, "logs.db");
    const result = openLog(path, DEFAULT_LOG_SETTINGS);
    if (!result.log) throw new Error(result.off);
    logs.push(result.log);
    const manager = new IrcManager({ log: result.log });
    managers.push(manager);
    manager.addServer({
      id: "local", name: "local", host: "127.0.0.1", port: irc.port,
      tls: false, nick, channels: ["#honk"], autoConnect: false,
    });
    const lines = () => manager.getSnapshot().servers[0]?.buffers[other]?.messages ?? [];
    const code = () => lines().flatMap((line) => {
      const match = /^Compare this code with .*?: (\d{3} \d{3})\./.exec(line.text);
      return match ? [match[1]] : [];
    }).at(-1);
    return { manager, path, lines, code };
  }

  try {
    const a = peer("cedar", "maple");
    const b = peer("maple", "cedar");
    for (const mgr of managers) {
      await mgr.connectServer("local");
      await until(() => Boolean(mgr.getSnapshot().servers[0]?.buffers["#honk"]));
    }
    a.manager.openDm("local", "maple");
    b.manager.openDm("local", "cedar");
    a.manager.handleInput(plainControl);
    await until(() => b.lines().some((line) => line.text === plainControl));
    a.manager.handleInput("/secure");
    await until(() => b.lines().some((line) => line.text.includes("asks for an encrypted chat")));
    b.manager.handleInput("/secure");
    await until(() => Boolean(a.code() && b.code()));
    expect(a.code()).toBe(b.code());
    a.manager.handleInput("/secure ok");
    b.manager.handleInput("/secure ok");
    a.manager.handleInput(message);
    await until(() => b.lines().some((line) => line.kind === "message" && line.text === message));
    b.manager.handleInput("/me " + action);
    await until(() => a.lines().some((line) => line.kind === "action" && line.text === action));
    expect(a.manager.handleInput("/notice maple " + declined)).toBe("refused");
    a.manager.handleInput("/secure off");
    await until(() => b.lines().some((line) => line.text.includes("ended the encrypted chat")));
    expect(b.manager.handleInput(afterClose)).toBe("refused");
    const wire = irc.received.filter((line) => line.command === "PRIVMSG");
    expect(wire.map((line) => parseWire(line.params[1] ?? "")?.op ?? "plain"))
      .toEqual(["plain", "commit", "key", "open", "m", "m", "end"]);
    for (const body of [message, action, declined, afterClose]) {
      expect(irc.received.some((line) => line.raw.includes(body))).toBe(false);
    }
    for (const log of logs) log.flush();
    for (const endpoint of [a, b]) {
      const db = new Database(endpoint.path, { readonly: true });
      try {
        const bodies = db.query("SELECT text FROM message").all().map((row) => row.text);
        expect(bodies).toContain(plainControl);
        expect(bodies).not.toContain(message);
        expect(bodies).not.toContain(action);
        expect(bodies.some((text) => typeof text === "string" && text.startsWith("+honk-e2e "))).toBe(false);
      } finally {
        db.close();
      }
    }
    console.log("Matching codes; two data frames; no private body on IRC; ordinary control present and private bodies absent in both SQLite Logs; notice and post-close send refused.");
  } finally {
    for (const mgr of managers) mgr.disconnectAll();
    await irc.stop();
    for (const log of logs) log.close();
    rmSync(runDir, { recursive: true, force: true });
  }
});

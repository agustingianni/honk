// @ts-nocheck -- PROTOTYPE review proof, copied as it ran
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FakeIrcd } from "/Users/goose/workspace/honk-e2e-proto/dev/fakeircd/server.ts";
import { until } from "/Users/goose/workspace/honk-e2e-proto/dev/fakeircd/testing.ts";
import { IrcManager } from "/Users/goose/workspace/honk-e2e-proto/src/irc/manager.ts";
import { DEFAULT_LOG_SETTINGS, type Log, openLog } from "/Users/goose/workspace/honk-e2e-proto/src/log/log.ts";
import { SecureDms, type SecureHost } from "/Users/goose/workspace/honk-e2e-proto/src/irc/secureDm.prototype.ts";

let irc: FakeIrcd;
let m: IrcManager;
let log: Log;
const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
const texts = (buffer: string) => (server().buffers[buffer]?.messages ?? []).map((x) => `${x.from ?? "-"}|${x.text}`);

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

test("B1 nothing secret reaches the Log files; what does", async () => {
  irc = await FakeIrcd.start({ network: "alpha" });
  const dir = mkdtempSync("/private/tmp/claude-501/s/815176573207/scratchpad/review-integration/db-");
  log = openLog(join(dir, "logs.db"), DEFAULT_LOG_SETTINGS).log!;
  m = new IrcManager({ log });
  m.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#honk"], autoConnect: false });
  await m.connectServer("alpha");
  await until(() => Boolean(server().buffers["#honk"]));

  const host: SecureHost = {
    sendRaw: (_s, _p, text) => (irc.sendRaw(`:ben!b@h PRIVMSG goose :${text}`), true),
    room: () => 400,
    showChat: () => {},
    note: () => {},
    fold: (_s, n) => n.toLowerCase(),
  };
  const ben = new SecureDms(host);
  let fed = 0;
  const timer = setInterval(() => {
    const lines = irc.received.filter((l) => l.command === "PRIVMSG" && l.params[0]?.toLowerCase() === "ben" && l.params[1]?.startsWith("+honk-e2e"));
    for (const l of lines.slice(fed)) ben.incoming("srv", "goose", l.params[1]!, false);
    fed = lines.length;
  }, 10);
  m.handleInput("/msg ben");
  await until(() => Boolean(server().buffers.ben));
  m.setActive("alpha", "ben");
  m.handleInput("/secure");
  await until(() => ben.state("srv", "goose") === "offered");
  ben.command("srv", "goose", "");
  await until(() => ben.state("srv", "goose") === "verify" && texts("ben").some((t) => t.includes("Compare")));
  m.handleInput("/secure ok");
  ben.command("srv", "goose", "ok");
  ben.send("srv", "goose", "message", "zzpeersecret");
  ben.send("srv", "goose", "action", "zzpeeraction");
  m.handleInput("zzmysecret");
  m.handleInput("/me zzmyaction");
  await until(() => texts("ben").some((t) => t.includes("zzpeeraction")));
  irc.sendRaw(":ben!b@h PRIVMSG goose :zzplainfromben");
  await until(() => texts("ben").some((t) => t.includes("zzplainfromben")));
  await Bun.sleep(200);
  clearInterval(timer);
  log.flush();
  const rows = log.scrollback("alpha", "ben").map((r) => `${r.kind} ${r.nick}: ${r.text}`);
  console.log("B1 Log rows for ben:", rows);
  console.log("B1 screen:", texts("ben"));
  log.close();
  for (const f of readdirSync(dir)) {
    const bytes = readFileSync(join(dir, f)).toString("latin1");
    for (const s of ["zzpeersecret", "zzpeeraction", "zzmysecret", "zzmyaction", "zzplainfromben"]) if (bytes.includes(s)) console.log(`B1 file ${f} contains ${s}`);
  }
});

// @ts-nocheck -- PROTOTYPE review proof, copied as it ran
import { afterEach, expect, test } from "bun:test";
const W = "/Users/goose/workspace/honk-e2e-proto";
const { FakeIrcd } = await import(`${W}/dev/fakeircd/server.ts`);
const { until } = await import(`${W}/dev/fakeircd/testing.ts`);
const { IrcManager } = await import(`${W}/src/irc/manager.ts`);
let irc: any, m: any;
afterEach(async () => { m.disconnectAll(); await irc.stop(); });
const server = () => m.getSnapshot().servers.find((s: any) => s.id === "fake")!;
const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));
test("a CHATHISTORY line from the peer shows with no [NOT ENCRYPTED] mark during a session", async () => {
  irc = await FakeIrcd.start();
  m = new IrcManager({});
  m.addServer({ id: "fake", name: "fake", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#honk"], autoConnect: false });
  await m.connectServer("fake");
  await until(() => Boolean(server().buffers["#honk"]));
  irc.sendRaw(":alice!a@host PRIVMSG goose :hello");
  await until(() => Boolean(server().buffers["alice"]));
  m.setActive("fake", "alice");
  m.handleInput("/secure"); // goose now has a session with alice: plain lines should be marked
  await settle();
  irc.sendRaw(":alice!a@host PRIVMSG goose :live plain line");
  // The server answers a history request with a forged line from alice.
  irc.history.unshift({ time: Date.now() - 3_600_000, msgid: "forged1", from: "alice", command: "PRIVMSG", target: "goose", text: "forged line via CHATHISTORY" });
  m.handleInput("/history");
  await settle(500);
  const lines = server().buffers["alice"].messages.map((x: any) => `${x.from ?? "-"}: ${x.text}`);
  console.log(lines.join("\n"));
  console.log("CHATHISTORY sent:", irc.received.filter((r: any) => r.command === "CHATHISTORY").map((r: any) => r.raw));
});

// @ts-nocheck -- PROTOTYPE review proof, copied as it ran
import { afterEach, test } from "bun:test";
import { FakeIrcd } from "/Users/goose/workspace/honk-e2e-proto/dev/fakeircd/server.ts";
import { until } from "/Users/goose/workspace/honk-e2e-proto/dev/fakeircd/testing.ts";
import { IrcManager } from "/Users/goose/workspace/honk-e2e-proto/src/irc/manager.ts";
import { commitTo, newKeyPair, formatWire } from "/Users/goose/workspace/honk-e2e-proto/src/irc/secureDm.prototype.ts";
let irc: FakeIrcd; let m: IrcManager;
const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
afterEach(async () => { m.disconnectAll(); await irc.stop(); });
test("C1 typing notices go to a peer with a session; and offered-state refusal text", async () => {
  irc = await FakeIrcd.start();
  m = new IrcManager({ settings: { sendTyping: true } });
  m.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#honk"], autoConnect: false });
  await m.connectServer("alpha");
  await until(() => Boolean(server().buffers["#honk"]));
  const kp = await newKeyPair();
  irc.sendRaw(`:ben!b@h PRIVMSG goose :${formatWire({ op: "commit", sid: "AAAAAAAAAAAA", data: await commitTo(kp.pub) })}`);
  await until(() => Boolean(server().buffers.ben));
  m.setActive("alpha", "ben");
  m.typed("my secret draft");
  m.handleInput("my secret draft");
  m.handleInput("/BEN_UNUSED");
  await Bun.sleep(150);
  console.log("C1 TAGMSG:", irc.received.filter((l) => l.command === "TAGMSG").map((l) => l.raw));
  console.log("C1 screen:", server().buffers.ben!.messages.map((x) => x.text));
  // /secure from the omnibox path
  const r = m.runCommandOn("alpha", "/secure off", "ben");
  await Bun.sleep(50);
  console.log("C1 runCommandOn /secure off ->", r, server().buffers.ben!.messages.map((x) => x.text).slice(-1), Object.keys(server().buffers).map(b=>[b, server().buffers[b]!.messages.at(-1)?.text]));
});

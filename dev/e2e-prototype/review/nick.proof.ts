// @ts-nocheck -- PROTOTYPE review proof, copied as it ran
// A NICK line (real or forged by the server) moves the DM buffer to a nick with no
// session, so the next line goose types goes out in plain text.
import { afterEach, expect, test } from "bun:test";
const W = "/Users/goose/workspace/honk-e2e-proto";
const { FakeIrcd } = await import(`${W}/dev/fakeircd/server.ts`);
const { until } = await import(`${W}/dev/fakeircd/testing.ts`);
const { IrcManager } = await import(`${W}/src/irc/manager.ts`);
const { SecureDms } = await import(`${W}/src/irc/secureDm.prototype.ts`);

let irc: any;
let m: any;
afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

const server = () => m.getSnapshot().servers.find((s: any) => s.id === "fake")!;
const settle = () => new Promise((r) => setTimeout(r, 100));

async function setup() {
  irc = await FakeIrcd.start();
  m = new IrcManager({});
  m.addServer({ id: "fake", name: "fake", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#honk"], autoConnect: false });
  await m.connectServer("fake");
  await until(() => Boolean(server().buffers["#honk"]));
  irc.join("alice", "#honk");
  // alice is a honk too, played here; her lines go through the fake server.
  const aliceNotes: string[] = [];
  const alice = new SecureDms({
    sendRaw: (_s, _p, text) => (irc.sendRaw(`:alice!a@host PRIVMSG goose :${text}`), true),
    room: () => 400,
    showChat: (_s, _p, _k, text) => aliceNotes.push(`CHAT ${text}`),
    note: (_s, _p, t) => aliceNotes.push(t),
    fold: (_s, n) => n.toLowerCase(),
  });
  // Feed goose's PRIVMSGs to alice into alice's honk.
  let seen = 0;
  const pump = setInterval(() => {
    for (; seen < irc.received.length; seen++) {
      const r = irc.received[seen];
      if (r.command === "PRIVMSG" && r.params[0].toLowerCase() === "alice") alice.incoming("fake", "goose", r.params[1], false);
    }
  }, 5);
  irc.sendRaw(":alice!a@host PRIVMSG goose :hi, let's go secure");
  await until(() => Boolean(server().buffers["alice"]));
  m.setActive("fake", "alice");
  return { alice, aliceNotes, stop: () => clearInterval(pump) };
}

test("a NICK change after /secure ok sends the next line in plain text", async () => {
  const { alice, aliceNotes, stop } = await setup();
  m.handleInput("/secure");
  await settle();
  alice.command("fake", "goose", ""); // alice accepts
  await settle();
  m.handleInput("/secure ok");
  alice.command("fake", "goose", "ok");
  expect(alice.state("fake", "goose")).toBe("secure");
  m.handleInput("first secret");
  await settle();
  expect(aliceNotes).toContain("CHAT first secret");

  // The server forges (or alice really does) a nick change.
  irc.sendRaw(":alice!a@host NICK :alice2");
  await until(() => Boolean(server().buffers["alice2"]));
  const active = m.getSnapshot().active;
  console.log("active buffer now:", JSON.stringify(active));
  console.log("buffer alice2 lines:", server().buffers["alice2"].messages.map((x: any) => `${x.type}: ${x.text}`));
  m.handleInput("second secret, should be encrypted");
  await settle();
  const plain = irc.received.filter((r: any) => r.command === "PRIVMSG" && r.raw.includes("second secret"));
  console.log("server saw:", plain.map((r: any) => r.raw));
  stop();
  expect(plain.length).toBe(1);
});

test("forged plain lines: from the peer's new nick, and from yourself, show with no mark", async () => {
  const { alice, stop } = await setup();
  m.handleInput("/secure");
  await settle();
  alice.command("fake", "goose", "");
  await settle();
  m.handleInput("/secure ok");
  alice.command("fake", "goose", "ok");
  // Control: a plain line from alice is marked.
  irc.sendRaw(":alice!a@host PRIVMSG goose :plain from alice");
  // Forged self line in the encrypted DM, live path.
  irc.sendRaw(":goose!g@host PRIVMSG alice :forged line from me");
  await settle();
  irc.sendRaw(":alice!a@host NICK :alice2");
  await until(() => Boolean(server().buffers["alice2"]));
  irc.sendRaw(":alice2!a@host PRIVMSG goose :forged plain from alice2");
  await settle();
  const lines = server().buffers["alice2"].messages.map((x: any) => `${x.from ?? "-"}: ${x.text}`);
  console.log(lines.join("\n"));
  stop();
  expect(lines).toContain("alice2: forged plain from alice2");
});

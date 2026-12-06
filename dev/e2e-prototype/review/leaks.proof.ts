// @ts-nocheck -- PROTOTYPE review proof, copied as it ran
// Adversarial checks of the e2e prototype wiring. Run from the worktree:
//   cd /Users/goose/workspace/honk-e2e-proto && bun test <this file>
import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "/Users/goose/workspace/honk-e2e-proto/dev/fakeircd/server.ts";
import { until } from "/Users/goose/workspace/honk-e2e-proto/dev/fakeircd/testing.ts";
import { IrcManager } from "/Users/goose/workspace/honk-e2e-proto/src/irc/manager.ts";
import { SecureDms, type SecureHost, commitTo, newKeyPair, formatWire } from "/Users/goose/workspace/honk-e2e-proto/src/irc/secureDm.prototype.ts";

let irc: FakeIrcd;
let m: IrcManager;
const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
const msgs = (buffer: string) => server().buffers[buffer]?.messages ?? [];
const texts = (buffer: string) => msgs(buffer).map((x) => `${x.from ?? "-"}|${x.text}`);
const privmsgsTo = (re: RegExp) => irc.received.filter((l) => (l.command === "PRIVMSG" || l.command === "NOTICE") && re.test(l.params[0] ?? ""));
const settle = () => Bun.sleep(80);

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "alpha" });
  m = new IrcManager();
  m.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#honk"], autoConnect: false });
  await m.connectServer("alpha");
  await until(() => Boolean(server().buffers["#honk"]));
});
afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

/** A forged commit from ben: honk now has a session ("offered") with ben. */
async function offeredBy(nick = "ben") {
  const kp = await newKeyPair();
  irc.sendRaw(`:${nick}!b@h PRIVMSG goose :${formatWire({ op: "commit", sid: "AAAAAAAAAAAA", data: await commitTo(kp.pub) })}`);
  await until(() => texts(nick).some((t) => t.includes("asks for an encrypted chat")));
  m.setActive("alpha", nick);
}

/** A real secure session between honk (goose, side a) and a test-side "ben". */
async function fullSession() {
  const benSeen: string[] = [];
  const host: SecureHost = {
    sendRaw: (_s, _peer, text) => (irc.sendRaw(`:ben!b@h PRIVMSG goose :${text}`), true),
    room: () => 400,
    showChat: (_s, _p, _k, text) => void benSeen.push(text),
    note: () => {},
    fold: (_s, n) => n.toLowerCase(),
  };
  const ben = new SecureDms(host);
  let fed = 0;
  const pump = () => {
    const lines = irc.received.filter((l) => l.command === "PRIVMSG" && l.params[0]?.toLowerCase() === "ben" && l.params[1]?.startsWith("+honk-e2e"));
    for (const l of lines.slice(fed)) ben.incoming("srv", "goose", l.params[1]!, false);
    fed = lines.length;
  };
  const timer = setInterval(pump, 10);
  m.handleInput("/msg ben");
  await until(() => Boolean(server().buffers.ben));
  m.setActive("alpha", "ben");
  m.handleInput("/secure");
  await until(() => ben.state("srv", "goose") === "offered");
  ben.command("srv", "goose", "");
  await until(() => texts("ben").some((t) => t.includes("Compare this code")));
  await until(() => ben.state("srv", "goose") === "verify");
  m.handleInput("/secure ok");
  ben.command("srv", "goose", "ok");
  return { ben, benSeen, stop: () => clearInterval(timer), pump };
}

test("A1 /msg to two targets sends plain text to the encrypted peer", async () => {
  await offeredBy();
  m.handleInput("/msg ben,carol secret-1");
  await settle();
  console.log("A1 wire:", privmsgsTo(/ben/i).map((l) => l.raw));
  expect(privmsgsTo(/ben/i).some((l) => l.raw.includes("secret-1"))).toBe(false);
});

test("A2 after the peer renames, typed text goes out in plain text", async () => {
  await offeredBy();
  irc.sendRaw(":ben!b@h NICK ben2");
  await until(() => Boolean(server().buffers.ben2));
  m.setActive("alpha", "ben2");
  m.handleInput("secret-2");
  await settle();
  console.log("A2 buffers:", Object.keys(server().buffers), "wire:", privmsgsTo(/ben/i).map((l) => l.raw));
  expect(privmsgsTo(/ben2/i).some((l) => l.raw.includes("secret-2"))).toBe(false);
});

test("A3 after the peer renames, a forged plain line from the new nick has no mark", async () => {
  await offeredBy();
  irc.sendRaw(":ben!b@h NICK ben2");
  await until(() => Boolean(server().buffers.ben2));
  irc.sendRaw(":ben2!b@h PRIVMSG goose :forged-3");
  await until(() => texts("ben2").some((t) => t.includes("forged-3")));
  console.log("A3:", texts("ben2"));
  expect(texts("ben2").some((t) => t.includes("[NOT ENCRYPTED] forged-3"))).toBe(true);
});

test("A4 a draft/multiline batch from the peer has no mark", async () => {
  await offeredBy();
  irc.sendRaw("@time=2026-12-06T00:00:00.000Z :ben!b@h BATCH +ml draft/multiline goose");
  irc.sendRaw("@batch=ml :ben!b@h PRIVMSG goose :forged-4a");
  irc.sendRaw("@batch=ml :ben!b@h PRIVMSG goose :forged-4b");
  irc.sendRaw(":fake.irc BATCH -ml");
  await until(() => texts("ben").some((t) => t.includes("forged-4a")));
  console.log("A4:", texts("ben"));
  expect(texts("ben").some((t) => t.includes("[NOT ENCRYPTED]") && t.includes("forged-4a"))).toBe(true);
});

test("A5 a draft/multiline batch whose text is a protocol line shows as text", async () => {
  irc.sendRaw(":ben!b@h BATCH +ml draft/multiline goose");
  irc.sendRaw("@batch=ml :ben!b@h PRIVMSG goose :+honk-e2e 1 end AAAAAAAAAAAA");
  irc.sendRaw(":fake.irc BATCH -ml");
  irc.sendRaw(":ben!b@h NOTICE goose :+honk-e2e 1 end BBBBBBBBBBBB");
  irc.sendRaw(":ben!b@h PRIVMSG goose :\x01ACTION +honk-e2e 1 end CCCCCCCCCCCC\x01");
  await settle();
  await settle();
  const all = Object.keys(server().buffers).flatMap((b) => texts(b).map((t) => `${b}: ${t}`));
  console.log("A5:", all.filter((t) => t.includes("honk-e2e")));
  expect(all.some((t) => t.includes("+honk-e2e"))).toBe(false);
});

test("A6 a History (chathistory) line from the peer has no mark", async () => {
  await offeredBy();
  irc.sendRaw(":fake.irc BATCH +h chathistory ben");
  irc.sendRaw(`@batch=h;time=${new Date().toISOString()};msgid=x1 :ben!b@h PRIVMSG goose :forged-6`);
  irc.sendRaw(":fake.irc BATCH -h");
  await until(() => texts("ben").some((t) => t.includes("forged-6")), 1500).catch(() => {});
  console.log("A6:", texts("ben"));
  expect(texts("ben").some((t) => t.includes("forged-6") && !t.includes("[NOT ENCRYPTED]"))).toBe(false);
});

test("A7 a forged line 'from you' to the peer shows as your own line, no mark", async () => {
  await offeredBy();
  irc.sendRaw(":goose!g@h PRIVMSG ben :forged-7 as if I said it");
  await until(() => texts("ben").some((t) => t.includes("forged-7")), 1500).catch(() => {});
  console.log("A7:", texts("ben"), msgs("ben").at(-1)?.isSelf);
  expect(texts("ben").some((t) => t.includes("forged-7") && !t.includes("[NOT ENCRYPTED]"))).toBe(false);
});

test("A8 /ctcp to the peer goes out in plain text", async () => {
  await offeredBy();
  m.handleInput("/ctcp ben SECRETCMD secret-8");
  await settle();
  console.log("A8:", privmsgsTo(/ben/i).map((l) => l.raw));
});

test("A9 a fresh honk (restart) sends plain text to a DM that was encrypted, with no warning", async () => {
  await offeredBy();
  m.disconnectAll();
  m = new IrcManager();
  m.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#honk"], autoConnect: false });
  await m.connectServer("alpha");
  await until(() => Boolean(server().buffers["#honk"]));
  m.handleInput("/msg ben secret-9");
  await settle();
  console.log("A9:", privmsgsTo(/ben/i).map((l) => l.raw).filter((r) => r.includes("secret-9")), texts("ben"));
});

test("A10 in a secure chat, a decrypted line fires a Mention event with its text", async () => {
  const events: string[] = [];
  m.onMention((e) => events.push(e.text));
  const s = await fullSession();
  s.ben.send("srv", "goose", "message", "decrypted-secret-10");
  await until(() => texts("ben").some((t) => t.includes("decrypted-secret-10")));
  // sending from honk side too
  m.handleInput("hello encrypted");
  await settle();
  s.pump();
  await settle();
  console.log("A10 mentions:", events, "ben saw:", s.benSeen);
  console.log("A10 wire to ben:", privmsgsTo(/ben/i).map((l) => l.raw.slice(0, 60)));
  s.stop();
});

test("A11 in a secure chat, the peer renames; typing in the renamed DM", async () => {
  const s = await fullSession();
  irc.sendRaw(":ben!b@h NICK ben2");
  await until(() => Boolean(server().buffers.ben2));
  m.setActive("alpha", "ben2");
  m.handleInput("secret-11 after rename");
  await settle();
  console.log("A11 buffers:", Object.keys(server().buffers), "ben2:", texts("ben2").slice(-3));
  console.log("A11 wire:", privmsgsTo(/ben/i).map((l) => l.raw.slice(0, 70)));
  s.stop();
  expect(privmsgsTo(/ben2/i).some((l) => l.raw.includes("secret-11"))).toBe(false);
});

test("A12 third party takes the old nick: their plain line in the DM 'ben'", async () => {
  const s = await fullSession();
  irc.sendRaw(":ben!b@h NICK ben2");
  await until(() => Boolean(server().buffers.ben2));
  irc.sendRaw(":ben!evil@h PRIVMSG goose :third-party-12");
  await until(() => Object.keys(server().buffers).some((b) => texts(b).some((t) => t.includes("third-party-12"))));
  const where = Object.keys(server().buffers).filter((b) => texts(b).some((t) => t.includes("third-party-12")));
  console.log("A12:", where, where.map((b) => texts(b).slice(-2)));
  s.stop();
});

// @ts-nocheck -- PROTOTYPE review proof, copied as it ran
import { expect, test } from "bun:test";
import { commitTo, formatWire, newKeyPair, parseWire, SecureDms, type SecureHost } from "/Users/goose/workspace/honk-e2e-proto/src/irc/secureDm.prototype.ts";

function honk(me: string, relay: (from: string, to: string, text: string) => void) {
  const seen = { chat: [] as string[], notes: [] as string[], sent: [] as string[] };
  const host: SecureHost = {
    sendRaw: (_s, peer, text) => (seen.sent.push(text), relay(me, peer, text), true),
    room: () => 400,
    showChat: (_s, _p, _k, text, self) => seen.chat.push(`${self ? "me" : "peer"}: ${text}`),
    note: (_s, _p, text) => seen.notes.push(text),
    fold: (_s, n) => n.toLowerCase(),
  };
  return { dms: new SecureDms(host), seen };
}
const settle = () => new Promise((r) => setTimeout(r, 30));
const sid = "AAAAAAAAAAAA";

test("A: an 'end' that arrives while the 'open' job runs is undone: closed -> verify", async () => {
  const bob = honk("bob", () => {});
  const kp = await newKeyPair();
  bob.dms.incoming("srv", "alice", formatWire({ op: "commit", sid, data: await commitTo(kp.pub) }), false);
  bob.dms.command("srv", "alice", "");
  await settle();
  bob.dms.incoming("srv", "alice", formatWire({ op: "open", sid, data: kp.pub }), false);
  bob.dms.incoming("srv", "alice", formatWire({ op: "end", sid }), false); // same tick
  console.log("A state right after end:", "(closed expected)");
  await settle();
  console.log("A state later:", bob.dms.state("srv", "alice"));
  console.log("A notes:", bob.seen.notes.slice(-2));
  expect(bob.dms.state("srv", "alice")).toBe("verify");
  bob.dms.command("srv", "alice", "ok");
  console.log("A after ok:", bob.dms.state("srv", "alice"));
});

test("B: a stale job shows a code after the session was replaced; the newest note is that old code", async () => {
  const alice = honk("alice", () => {});
  alice.dms.command("srv", "bob", "");
  await settle();
  const mine = parseWire(alice.seen.sent[0]!)!;
  const m1 = await newKeyPair();
  alice.dms.incoming("srv", "bob", formatWire({ op: "key", sid: mine.sid, data: m1.pub }), false);
  // Same tick: a new commit replaces the session.
  const m2 = await newKeyPair();
  alice.dms.incoming("srv", "bob", formatWire({ op: "commit", sid: "BBBBBBBBBBBB", data: await commitTo(m2.pub) }), false);
  await settle();
  console.log("B notes:", alice.seen.notes);
  console.log("B state:", alice.dms.state("srv", "bob"));
});

test("C: abort of an old session clobbers the new session that replaced it", async () => {
  const bob = honk("bob", () => {});
  const kp = await newKeyPair();
  const other = await newKeyPair();
  bob.dms.incoming("srv", "alice", formatWire({ op: "commit", sid, data: await commitTo(kp.pub) }), false);
  bob.dms.command("srv", "alice", "");
  await settle();
  bob.dms.incoming("srv", "alice", formatWire({ op: "open", sid, data: other.pub }), false); // bad open -> abort later
  bob.dms.incoming("srv", "alice", formatWire({ op: "commit", sid: "CCCCCCCCCCCC", data: await commitTo(kp.pub) }), false);
  console.log("C state right after the new commit:", bob.dms.state("srv", "alice"));
  await settle();
  console.log("C state later:", bob.dms.state("srv", "alice"), bob.seen.notes.slice(-2));
});

test("D: alice's own commit reflected back to her flips her to role b on her own sid", async () => {
  const alice = honk("alice", () => {});
  alice.dms.command("srv", "bob", "");
  await settle();
  alice.dms.incoming("srv", "bob", alice.seen.sent[0]!, false);
  await settle();
  console.log("D state:", alice.dms.state("srv", "bob"), "sent:", alice.seen.sent.map((l) => l.split(" ")[2]));
});

test("E: forged nicks: each one makes a session (no bound), and a commit blocks plain DMs with a bad note", async () => {
  const me = honk("me", () => {});
  const before = process.memoryUsage().heapUsed;
  for (let i = 0; i < 200000; i++) me.dms.incoming("srv", `n${i}`, `+honk-e2e 1 end ${sid}`, false); // ignored: no session
  for (let i = 0; i < 200000; i++) me.dms.incoming("srv", `n${i}`, formatWire({ op: "commit", sid, data: new Uint8Array(32) }), false);
  Bun.gc(true);
  console.log("E heap growth for 200k forged nicks (MB):", ((process.memoryUsage().heapUsed - before) / 1e6).toFixed(1));
  console.log("E send to n5:", me.dms.send("srv", "n5", "message", "hello"), me.seen.notes.at(-1));
});

test("F: the server drops a message silently; the next one is accepted with no note", async () => {
  const peers: Record<string, ReturnType<typeof honk>> = {};
  let dropNext = false;
  const relay = (from: string, to: string, text: string) =>
    queueMicrotask(() => {
      if (dropNext && parseWire(text)?.op === "m") return void (dropNext = false);
      peers[to]!.dms.incoming("srv", from, text, false);
    });
  peers.alice = honk("alice", relay);
  peers.bob = honk("bob", relay);
  peers.alice.dms.command("srv", "bob", "");
  await settle();
  peers.bob.dms.command("srv", "alice", "");
  await settle();
  peers.alice.dms.command("srv", "bob", "ok");
  peers.bob.dms.command("srv", "alice", "ok");
  dropNext = true;
  peers.alice.dms.send("srv", "bob", "message", "do NOT sell");
  peers.alice.dms.send("srv", "bob", "message", "the shares");
  await settle();
  console.log("F bob sees:", peers.bob.seen.chat, "notes after ok:", peers.bob.seen.notes.filter((n) => /could not|dropped/.test(n)));
});

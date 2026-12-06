// PROTOTYPE tests for secureDm.prototype.ts: two honks wired through a fake server.
import { expect, test } from "bun:test";
import { commitTo, formatWire, maxPlainBytes, newKeyPair, parseWire, SecureDms, type SecureHost } from "./secureDm.prototype.ts";

interface Seen {
  chat: { peer: string; text: string; self: boolean }[];
  notes: string[];
  sent: { to: string; text: string }[];
}

/** One honk, nick `me`. `relay` decides what the "server" does with each line it sends. */
function honk(me: string, relay: (from: string, to: string, text: string) => void) {
  const seen: Seen = { chat: [], notes: [], sent: [] };
  const host: SecureHost = {
    sendRaw: (_s, peer, text) => {
      seen.sent.push({ to: peer, text });
      relay(me, peer, text);
      return true;
    },
    room: () => 400,
    showChat: (_s, peer, _k, text, self) => seen.chat.push({ peer, text, self }),
    note: (_s, _p, text) => seen.notes.push(text),
    fold: (_s, n) => n.toLowerCase(),
  };
  return { dms: new SecureDms(host), seen };
}

const settle = () => new Promise((r) => setTimeout(r, 30));
const codeOf = (notes: string[]) => notes.map((n) => /: (\d{3} \d{3})\. If it matches/.exec(n)?.[1]).filter(Boolean).at(-1);

function pair() {
  const peers: Record<string, ReturnType<typeof honk>> = {};
  const relay = (from: string, to: string, text: string) => queueMicrotask(() => peers[to]?.dms.incoming("srv", from, text, false));
  peers.alice = honk("alice", relay);
  peers.bob = honk("bob", relay);
  return peers as { alice: ReturnType<typeof honk>; bob: ReturnType<typeof honk> };
}

test("both sides get the same code, and messages go both ways after /secure ok", async () => {
  const { alice, bob } = pair();
  alice.dms.command("srv", "bob", "");
  await settle();
  expect(bob.dms.state("srv", "alice")).toBe("offered");
  bob.dms.command("srv", "alice", "");
  await settle();
  const ca = codeOf(alice.seen.notes);
  expect(ca).toBeDefined();
  expect(codeOf(bob.seen.notes)).toBe(ca);
  // Not sent before the check.
  expect(alice.dms.send("srv", "bob", "message", "too early")).toBe(false);
  alice.dms.command("srv", "bob", "ok");
  alice.dms.send("srv", "bob", "message", "hi bob");
  await settle();
  expect(bob.seen.chat).toEqual([]); // held until bob confirms
  bob.dms.command("srv", "alice", "ok");
  expect(bob.seen.chat).toEqual([{ peer: "alice", text: "hi bob", self: false }]);
  bob.dms.send("srv", "alice", "message", "hi alice ✓ ünïcode");
  await settle();
  expect(alice.seen.chat.at(-1)).toEqual({ peer: "bob", text: "hi alice ✓ ünïcode", self: false });
  // No plain text on the wire.
  for (const s of [...alice.seen.sent, ...bob.seen.sent]) expect(s.text).not.toContain("hi");
});

test("a long message is cut into lines that fit", async () => {
  const { alice, bob } = pair();
  alice.dms.command("srv", "bob", "");
  await settle();
  bob.dms.command("srv", "alice", "");
  await settle();
  alice.dms.command("srv", "bob", "ok");
  bob.dms.command("srv", "alice", "ok");
  const long = "é".repeat(500);
  alice.dms.send("srv", "bob", "message", long);
  await settle();
  expect(bob.seen.chat.map((c) => c.text).join("")).toBe(long);
  for (const s of alice.seen.sent) expect(Buffer.byteLength(s.text)).toBeLessThanOrEqual(400);
  expect(maxPlainBytes(400)).toBeGreaterThan(200);
});

test("a replayed message is refused", async () => {
  const { alice, bob } = pair();
  alice.dms.command("srv", "bob", "");
  await settle();
  bob.dms.command("srv", "alice", "");
  await settle();
  alice.dms.command("srv", "bob", "ok");
  bob.dms.command("srv", "alice", "ok");
  alice.dms.send("srv", "bob", "message", "once");
  await settle();
  const wire = alice.seen.sent.at(-1)!.text;
  bob.dms.incoming("srv", "alice", wire, false);
  await settle();
  expect(bob.seen.chat.filter((c) => c.text === "once").length).toBe(1);
  expect(bob.seen.notes.at(-1)).toContain("could not be read");
});

test("a server in the middle gets two different codes", async () => {
  // The server answers each side with its own keys, honestly following the protocol.
  const peers: Record<string, ReturnType<typeof honk>> = {};
  const mitm = await newKeyPair();
  const mitmCommit = await commitTo(mitm.pub);
  const relay = (from: string, to: string, text: string) =>
    queueMicrotask(async () => {
      const w = parseWire(text)!;
      let out = text;
      if (w.op === "commit") out = formatWire({ op: "commit", sid: w.sid, data: mitmCommit });
      if (w.op === "key" || w.op === "open") out = formatWire({ op: w.op, sid: w.sid, data: mitm.pub });
      peers[to]!.dms.incoming("srv", from, out, false);
    });
  peers.alice = honk("alice", relay);
  peers.bob = honk("bob", relay);
  peers.alice.dms.command("srv", "bob", "");
  await settle();
  peers.bob.dms.command("srv", "alice", "");
  await settle();
  const ca = codeOf(peers.alice.seen.notes);
  const cb = codeOf(peers.bob.seen.notes);
  expect(ca).toBeDefined();
  expect(cb).toBeDefined();
  expect(ca).not.toBe(cb);
});

test("an open that does not match the commit aborts", async () => {
  const { alice, bob } = pair();
  // bob gets a commit, then an open for another key.
  const kp = await newKeyPair();
  const other = await newKeyPair();
  bob.dms.incoming("srv", "alice", formatWire({ op: "commit", sid: "AAAAAAAAAAAA", data: await commitTo(kp.pub) }), false);
  bob.dms.command("srv", "alice", "");
  await settle();
  bob.dms.incoming("srv", "alice", formatWire({ op: "open", sid: "AAAAAAAAAAAA", data: other.pub }), false);
  await settle();
  expect(bob.seen.notes.at(-1)).toContain("does not match");
  expect(bob.dms.send("srv", "alice", "message", "x")).toBe(false);
  void alice;
});

test("the parser is strict", () => {
  expect(parseWire("+honk-e2e 1 end AAAAAAAAAAAA")).toEqual({ op: "end", sid: "AAAAAAAAAAAA" });
  expect(parseWire("+honk-e2e 1 end AAAAAAAAAAAA ")).toBeUndefined();
  expect(parseWire("+honk-e2e 1 key AAAAAAAAAAAA AAAA")).toBeUndefined(); // not 32 bytes
  expect(parseWire("+honk-e2e 2 end AAAAAAAAAAAA")).toBeUndefined();
});

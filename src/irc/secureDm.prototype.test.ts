// PROTOTYPE tests for secureDm.prototype.ts: two honks wired through a fake server.
import { expect, test } from "bun:test";
import { memoryTrust, type TrustStore } from "./githubVerify.prototype.ts";
import { type HonkKey, memoryHonkKey } from "./honkKey.prototype.ts";
import { commitTo, formatWire, maxPlainBytes, newKeyPair, parseWire, type SavedSession, SecureDms, type SecureHost } from "./secureDm.prototype.ts";

interface Seen {
  chat: { peer: string; text: string; self: boolean }[];
  notes: string[];
  sent: { to: string; text: string }[];
  saved: SavedSession[];
}

/** One honk, nick `me`. `relay` decides what the "server" does with each line it sends. */
function honk(me: string, relay: (from: string, to: string, text: string) => void, keep: { key?: Promise<HonkKey>; trust?: TrustStore } = {}) {
  const seen: Seen = { chat: [], notes: [], sent: [], saved: [] };
  const key = keep.key ?? memoryHonkKey();
  const trust = keep.trust ?? memoryTrust();
  const host: SecureHost = {
    honkKey: () => key,
    trust,
    sendRaw: (_s, peer, text) => {
      activity++;
      seen.sent.push({ to: peer, text });
      relay(me, peer, text);
      return true;
    },
    room: () => 400,
    showChat: (_s, peer, _k, text, self) => {
      activity++;
      seen.chat.push({ peer, text, self });
    },
    note: (_s, _p, text) => {
      activity++;
      seen.notes.push(text);
    },
    fold: (_s, n) => n.toLowerCase(),
    me: () => me,
    save: (entries) => (seen.saved = entries),
  };
  return { dms: new SecureDms(host), seen, key, trust };
}

type Honk = ReturnType<typeof honk>;
/** Bumped by every line sent, note and chat Line, in every honk of the test. */
let activity = 0;
/** Waits until no honk did anything for 40 ms (at most 3 s), instead of a fixed time
 *  that a cold start of Bun's crypto can overrun. */
async function settle(): Promise<void> {
  const start = Date.now();
  let seen = -1;
  while (seen !== activity && Date.now() - start < 3000) {
    seen = activity;
    await new Promise((r) => setTimeout(r, 40));
  }
}
const codeOf = (h: Honk) => h.seen.notes.map((n) => /: (\d{3} \d{3})\. Then type/.exec(n)?.[1]).filter(Boolean).at(-1);

function pair() {
  const peers: Record<string, Honk> = {};
  const relay = (from: string, to: string, text: string) => queueMicrotask(() => peers[to]?.dms.incoming("srv", from, text, false));
  peers.alice = honk("alice", relay);
  peers.bob = honk("bob", relay);
  return Object.assign(peers as { alice: Honk; bob: Honk }, {
    /** bob's honk restarts: same honk key and trust file, chats gone, the saved list restored. */
    restartBob() {
      const old = peers.bob!;
      peers.bob = honk("bob", relay, { key: old.key, trust: old.trust });
      peers.bob.dms.restore(old.seen.saved);
      return peers.bob;
    },
  });
}

/** A handshake, then each side types the code the other reads aloud. */
async function securePair() {
  const p = pair();
  p.alice.dms.command("srv", "bob", "");
  await settle();
  p.bob.dms.command("srv", "alice", "");
  await settle();
  const [ca, cb] = [codeOf(p.alice)!, codeOf(p.bob)!];
  p.alice.dms.command("srv", "bob", cb);
  p.bob.dms.command("srv", "alice", ca);
  return p;
}

test("both sides get the same code, and the typed code turns encryption on", async () => {
  const { alice, bob } = pair();
  alice.dms.command("srv", "bob", "");
  await settle();
  expect(bob.dms.state("srv", "alice")).toBe("offered");
  bob.dms.command("srv", "alice", "");
  await settle();
  const ca = codeOf(alice);
  expect(ca).toBeDefined();
  const cb = codeOf(bob)!;
  expect(cb).toBeDefined();
  expect(cb).not.toBe(ca); // each side reads its own code and types the other's
  expect(alice.dms.send("srv", "bob", "message", "too early")).toBe(false);
  // "ok" is not enough, your own code is refused, and a wrong code changes nothing.
  alice.dms.command("srv", "bob", "ok");
  alice.dms.command("srv", "bob", ca!);
  expect(alice.seen.notes.at(-1)).toContain("is YOUR code");
  alice.dms.command("srv", "bob", ["000000", "111111", "222222"].find((c) => c !== ca!.replace(" ", "") && c !== cb.replace(" ", ""))!);
  expect(alice.dms.state("srv", "bob")).toBe("verify");
  alice.dms.command("srv", "bob", cb.replace(" ", ""));
  expect(alice.dms.state("srv", "bob")).toBe("secure");
  alice.dms.send("srv", "bob", "message", "hi bob");
  await settle();
  expect(bob.seen.chat).toEqual([]); // held until bob types the code
  bob.dms.command("srv", "alice", ca!);
  expect(bob.seen.chat).toEqual([{ peer: "alice", text: "hi bob", self: false }]);
  bob.dms.send("srv", "alice", "message", "hi alice, ünïcode");
  await settle();
  expect(alice.seen.chat.at(-1)).toEqual({ peer: "bob", text: "hi alice, ünïcode", self: false });
  // Whole messages: a short word such as "hi" turns up in random base64 now and then.
  for (const s of [...alice.seen.sent, ...bob.seen.sent]) {
    expect(s.text).not.toContain("hi bob");
    expect(s.text).not.toContain("hi alice");
  }
});

test("a long message is cut into lines that fit", async () => {
  const { alice, bob } = await securePair();
  const long = "é".repeat(500);
  alice.dms.send("srv", "bob", "message", long);
  await settle();
  expect(bob.seen.chat.map((c) => c.text).join("")).toBe(long);
  for (const s of alice.seen.sent) expect(Buffer.byteLength(s.text)).toBeLessThanOrEqual(400);
  expect(maxPlainBytes(400)).toBeGreaterThan(200);
});

test("a replayed line is refused", async () => {
  const { alice, bob } = await securePair();
  alice.dms.send("srv", "bob", "message", "once");
  await settle();
  const wire = alice.seen.sent.at(-1)!.text;
  bob.dms.incoming("srv", "alice", wire, false);
  await settle();
  expect(bob.seen.chat.filter((c) => c.text === "once").length).toBe(1);
  expect(bob.seen.notes.at(-1)).toContain("could not be read");
});

test("a gap in the counter shows a note", async () => {
  const peers: Record<string, Honk> = {};
  let dropNext = false;
  const relay = (from: string, to: string, text: string) =>
    queueMicrotask(() => {
      if (dropNext && parseWire(text)?.op === "m") {
        dropNext = false;
        return;
      }
      peers[to]?.dms.incoming("srv", from, text, false);
    });
  peers.alice = honk("alice", relay);
  peers.bob = honk("bob", relay);
  const { alice, bob } = peers as { alice: Honk; bob: Honk };
  alice.dms.command("srv", "bob", "");
  await settle();
  bob.dms.command("srv", "alice", "");
  await settle();
  alice.dms.command("srv", "bob", codeOf(bob)!);
  bob.dms.command("srv", "alice", codeOf(alice)!);
  dropNext = true;
  alice.dms.send("srv", "bob", "message", "do NOT sell");
  alice.dms.send("srv", "bob", "message", "the shares");
  await settle();
  expect(bob.seen.chat.map((c) => c.text)).toEqual(["the shares"]);
  expect(bob.seen.notes.some((n) => n.includes("1 encrypted line from alice never arrived"))).toBe(true);
});

test("a server in the middle gets two different codes", async () => {
  const peers: Record<string, Honk> = {};
  const mitm = await newKeyPair();
  const mitmCommit = await commitTo(mitm.pub);
  const relay = (from: string, to: string, text: string) =>
    queueMicrotask(() => {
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
  // Each side has different keys, so the honk-key lines cannot be read: neither side
  // ever gets to a code, and no line is shown.
  expect(peers.alice.dms.state("srv", "bob")).toBe("identify");
  expect(peers.bob.dms.state("srv", "alice")).toBe("identify");
  expect(peers.bob.seen.notes.some((n) => n.includes("could not be read"))).toBe(true);
});

test("an open that does not match the commit closes the chat, and plain text stays blocked", async () => {
  const { bob } = pair();
  const kp = await newKeyPair();
  const other = await newKeyPair();
  bob.dms.incoming("srv", "alice", formatWire({ op: "commit", sid: "AAAAAAAAAAAA", data: await commitTo(kp.pub) }), false);
  bob.dms.command("srv", "alice", "");
  await settle();
  bob.dms.incoming("srv", "alice", formatWire({ op: "open", sid: "AAAAAAAAAAAA", data: other.pub }), false);
  await settle();
  expect(bob.seen.notes.at(-1)).toContain("does not match");
  expect(bob.dms.required("srv", "alice")).toBe(true);
  expect(bob.dms.send("srv", "alice", "message", "x")).toBe(false);
});

test("a nick change moves the chat, and both nicks stay blocked for plain text", async () => {
  const { alice } = await securePair();
  alice.dms.rename("srv", "bob", "bob2");
  expect(alice.dms.state("srv", "bob2")).toBe("secure");
  expect(alice.dms.required("srv", "bob")).toBe(true);
  expect(alice.dms.send("srv", "bob2", "message", "still encrypted")).toBe(true);
  expect(alice.dms.send("srv", "bob", "message", "to the old nick")).toBe(false);
});

test("after a restart the DM refuses plain text until /secure or /secure off", async () => {
  const { alice } = await securePair();
  expect(alice.seen.saved).toEqual([{ serverId: "srv", nick: "bob", sid: expect.any(String) }]);
  const after = honk("alice", () => {});
  after.dms.restore(alice.seen.saved);
  expect(after.dms.required("srv", "bob")).toBe(true);
  expect(after.dms.send("srv", "bob", "message", "x")).toBe(false);
  expect(after.seen.notes.at(-1)).toContain("before honk restarted");
  after.dms.command("srv", "bob", "off");
  expect(after.dms.required("srv", "bob")).toBe(false);
});

test("a forged plain end does not close an encrypted chat; the real end does", async () => {
  const { alice, bob } = await securePair();
  const sid = parseWire(alice.seen.sent[0]!.text)!.sid;
  bob.dms.incoming("srv", "alice", formatWire({ op: "end", sid }), false);
  await settle();
  expect(bob.dms.state("srv", "alice")).toBe("secure");
  alice.dms.command("srv", "bob", "off");
  await settle();
  expect(bob.dms.state("srv", "alice")).toBe("closed");
  expect(bob.dms.send("srv", "alice", "message", "x")).toBe(false);
});

test("a new request does not end an encrypted chat", async () => {
  const { bob } = await securePair();
  const kp = await newKeyPair();
  bob.dms.incoming("srv", "alice", formatWire({ op: "commit", sid: "BBBBBBBBBBBB", data: await commitTo(kp.pub) }), false);
  expect(bob.dms.state("srv", "alice")).toBe("secure");
  expect(bob.seen.notes.at(-1)).toContain("This one goes on");
});

test("your own commit sent back to you closes the chat", async () => {
  const a = honk("alice", () => {});
  a.dms.command("srv", "bob", "");
  await settle();
  a.dms.incoming("srv", "bob", a.seen.sent[0]!.text, false);
  expect(a.dms.state("srv", "bob")).toBe("closed");
});

test("requests from strangers are limited", async () => {
  const a = honk("alice", () => {});
  const kp = await newKeyPair();
  const line = formatWire({ op: "commit", sid: "CCCCCCCCCCCC", data: await commitTo(kp.pub) });
  for (let i = 0; i < 100; i++) a.dms.incoming("srv", `x${i}`, line, false);
  expect(a.seen.notes.length).toBe(20);
});

test("the parser is strict", () => {
  expect(parseWire("+honk-e2e 1 end AAAAAAAAAAAA")).toEqual({ op: "end", sid: "AAAAAAAAAAAA" });
  expect(parseWire("+honk-e2e 1 end AAAAAAAAAAAA ")).toBeUndefined();
  expect(parseWire("+honk-e2e 1 key AAAAAAAAAAAA AAAA")).toBeUndefined();
  expect(parseWire("+honk-e2e 2 end AAAAAAAAAAAA")).toBeUndefined();
});

test("after bob restarts, alice's next line starts a new chat by itself and is sent again", async () => {
  const p = await securePair();
  await settle();
  const bob = p.restartBob();
  expect(bob.dms.state("srv", "alice")).toBe("closed");
  p.alice.dms.send("srv", "bob", "message", "are you there?");
  await settle();
  await settle();
  expect(p.alice.dms.state("srv", "bob")).toBe("secure");
  expect(bob.dms.state("srv", "alice")).toBe("secure");
  expect(bob.seen.chat).toEqual([{ peer: "alice", text: "are you there?", self: false }]);
  expect(p.alice.seen.notes.join("\n")).toContain("Sent 1 line again");
  expect(bob.seen.notes.join("\n")).toContain("No code needed");
  // The line shows once on alice's screen, not twice.
  expect(p.alice.seen.chat.filter((c) => c.text === "are you there?").length).toBe(1);
});

test("after bob restarts, bob's /secure replaces the chat alice still has, without a code", async () => {
  const p = await securePair();
  await settle();
  const bob = p.restartBob();
  bob.dms.command("srv", "alice", "");
  await settle();
  await settle();
  expect(p.alice.dms.state("srv", "bob")).toBe("secure");
  expect(bob.dms.state("srv", "alice")).toBe("secure");
  bob.dms.send("srv", "alice", "message", "back");
  await settle();
  expect(p.alice.seen.chat.at(-1)).toEqual({ peer: "bob", text: "back", self: false });
});

test("a second nochat soon after the first does not restart the chat again", async () => {
  const p = await securePair();
  await settle();
  p.restartBob();
  p.alice.dms.send("srv", "bob", "message", "one");
  await settle();
  await settle();
  expect(p.alice.dms.state("srv", "bob")).toBe("secure");
  p.restartBob();
  p.alice.dms.send("srv", "bob", "message", "two");
  await settle();
  expect(p.alice.dms.state("srv", "bob")).toBe("closed");
  expect(p.alice.seen.notes.at(-1)).toContain("lost the encrypted chat again");
});

test("a nochat for another chat, or with a counter alice never sent, changes nothing", async () => {
  const p = await securePair();
  await settle();
  const sid = parseWire(p.alice.seen.sent.at(-1)!.text)!.sid;
  const other = sid === "AAAAAAAAAAAA" ? "BBBBBBBBBBBB" : "AAAAAAAAAAAA";
  const nochat = (id: string, counter: bigint) => {
    const data = new Uint8Array(8);
    new DataView(data.buffer).setBigUint64(0, counter);
    return formatWire({ op: "nochat", sid: id, data });
  };
  p.alice.dms.incoming("srv", "bob", nochat(other, 0n), false);
  p.alice.dms.incoming("srv", "bob", nochat(sid, 1000n), false);
  await settle();
  expect(p.alice.dms.state("srv", "bob")).toBe("secure");
});

test("a second honk on the same account (a bouncer) does not end the chat the first one has", async () => {
  // bob runs two honks on one bouncer account: "laptop" has the chat, "vps" never had it.
  // The bouncer sends alice's lines to both, and each bob honk's own lines to the other as self.
  const peers: Record<string, Honk> = {};
  const relay = (from: string, _to: string, text: string) =>
    queueMicrotask(() => {
      if (from === "alice") {
        peers.laptop?.dms.incoming("srv", "alice", text, false);
        peers.vps?.dms.incoming("srv", "alice", text, false);
      } else {
        peers.alice?.dms.incoming("srv", "bob", text, false);
        peers[from === "laptop" ? "vps" : "laptop"]?.dms.incoming("srv", "bob", text, true);
      }
    });
  peers.alice = honk("alice", relay);
  // Both bob honks have the nick "bob"; the relay needs to know which one sent.
  peers.laptop = honk("bob", (_f, to, text) => relay("laptop", to, text));
  const alice = peers.alice;
  const laptop = peers.laptop;
  alice.dms.command("srv", "bob", "");
  await settle();
  laptop.dms.command("srv", "alice", "");
  await settle();
  alice.dms.command("srv", "bob", codeOf(laptop)!);
  laptop.dms.command("srv", "alice", codeOf(alice)!);
  const vps = honk("bob", (_f, to, text) => relay("vps", to, text));
  peers.vps = vps;
  alice.dms.send("srv", "bob", "message", "for bob");
  await settle();
  await settle();
  expect(vps.seen.sent.filter((x) => x.text.includes("nochat"))).toEqual([]);
  expect(alice.dms.state("srv", "bob")).toBe("secure");
  expect(laptop.seen.chat.at(-1)).toEqual({ peer: "alice", text: "for bob", self: false });
  expect(vps.seen.notes.at(-1)).toContain("another honk of yours");
});

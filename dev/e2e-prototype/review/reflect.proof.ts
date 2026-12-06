// @ts-nocheck -- PROTOTYPE review proof, copied as it ran
import { test } from "bun:test";
import { parseWire, SecureDms, type SecureHost } from "/Users/goose/workspace/honk-e2e-proto/src/irc/secureDm.prototype.ts";
function honk(me: string, relay: (f: string, t: string, x: string) => void) {
  const seen = { chat: [] as string[], notes: [] as string[], sent: [] as string[] };
  const host: SecureHost = { sendRaw: (_s, p, t) => (seen.sent.push(t), relay(me, p, t), true), room: () => 400,
    showChat: (_s, _p, _k, t, self) => seen.chat.push(`${self ? "me" : "peer"}: ${t}`), note: (_s, _p, t) => seen.notes.push(t), fold: (_s, n) => n.toLowerCase() };
  return { dms: new SecureDms(host), seen };
}
const settle = () => new Promise((r) => setTimeout(r, 30));
async function secured() {
  const peers: any = {};
  const relay = (f: string, t: string, x: string) => queueMicrotask(() => peers[t].dms.incoming("srv", f, x, false));
  peers.alice = honk("alice", relay); peers.bob = honk("bob", relay);
  peers.alice.dms.command("srv", "bob", ""); await settle();
  peers.bob.dms.command("srv", "alice", ""); await settle();
  peers.alice.dms.command("srv", "bob", "ok"); peers.bob.dms.command("srv", "alice", "ok");
  return peers;
}
test("reflection and cross-session replay", async () => {
  const s1 = await secured();
  s1.alice.dms.send("srv", "bob", "message", "to bob"); await settle();
  const wire = s1.alice.seen.sent.at(-1);
  s1.alice.dms.incoming("srv", "bob", wire, false); await settle(); // reflect to alice
  console.log("reflect: alice chat", s1.alice.seen.chat, "note:", s1.alice.seen.notes.at(-1).slice(0, 50));
  // Replay a line of session 1 into session 2 that uses the same sid (server picks the sid on a leg it controls: here simulate by rewriting).
  const s2 = await secured();
  const w = parseWire(wire)!;
  const sid2 = parseWire(s2.alice.seen.sent[0])!.sid;
  s2.bob.dms.incoming("srv", "alice", wire.replace(w.sid, sid2), false); await settle();
  console.log("cross-session: bob chat", s2.bob.seen.chat, "note:", s2.bob.seen.notes.at(-1).slice(0, 50));
});

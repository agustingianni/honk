// @ts-nocheck -- PROTOTYPE review proof, copied as it ran
import { test } from "bun:test";
import { commitTo, formatWire, newKeyPair, SecureDms, type SecureHost } from "/Users/goose/workspace/honk-e2e-proto/src/irc/secureDm.prototype.ts";
const settle = () => new Promise((r) => setTimeout(r, 30));
for (const ticks of [0, 1, 2, 3, 5, 8]) {
  test(`end after ${ticks} microtasks during open job`, async () => {
    const notes: string[] = [];
    const host: SecureHost = { sendRaw: () => true, room: () => 400, showChat: () => {}, note: (_s, _p, t) => notes.push(t), fold: (_s, n) => n.toLowerCase() };
    const bob = new SecureDms(host);
    const sid = "AAAAAAAAAAAA";
    const kp = await newKeyPair();
    bob.incoming("srv", "alice", formatWire({ op: "commit", sid, data: await commitTo(kp.pub) }), false);
    bob.command("srv", "alice", "");
    await settle();
    bob.incoming("srv", "alice", formatWire({ op: "open", sid, data: kp.pub }), false);
    for (let i = 0; i < ticks; i++) await Promise.resolve();
    bob.incoming("srv", "alice", formatWire({ op: "end", sid }), false);
    const right = bob.state("srv", "alice");
    await settle();
    console.log(`ticks=${ticks}: right after end=${right}, later=${bob.state("srv", "alice")}; last note: ${notes.at(-1)?.slice(0, 40)}`);
  });
}

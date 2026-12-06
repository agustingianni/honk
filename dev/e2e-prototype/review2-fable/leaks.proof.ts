// @ts-nocheck -- PROTOTYPE review proof, copied as it ran
import { afterEach, expect, test } from "bun:test";
import { codeIn, leaks, peerHonk, until, world, isSecureLine, type World } from "./helper.ts";

let w: World;
let bob: ReturnType<typeof peerHonk>;
afterEach(async () => { bob?.stop(); await w.stop(); });

// Drive goose (real manager) and bob (peer honk) to a secure DM, no MITM.
async function secureWith(w: World) {
  w.m.handleInput("/query bob");
  await until(() => Boolean(w.server().buffers["bob"]));
  w.m.setActive("alpha", "bob");
  const bob = peerHonk(w);
  w.m.handleInput("/secure");
  await until(() => bob.dms.state("srv", "goose") === "offered");
  bob.dms.command("srv", "goose", "");
  await until(() => bob.dms.state("srv", "goose") === "verify");
  await until(() => codeIn(w, "bob") !== undefined);
  const gooseCode = codeIn(w, "bob")!;
  const bobCode = bob.code()!;
  expect(gooseCode).toBe(bobCode); // no MITM, so same code
  w.m.handleInput(`/secure ${gooseCode.replace(" ", "")}`);
  bob.dms.command("srv", "goose", bobCode);
  await until(() => w.m.getSnapshot().servers[0].buffers["bob"].messages.some((x: any) => x.encrypted || /Encrypted\. The codes match/.test(x.text)));
  return bob;
}

test("secure path holds: typed message goes out encrypted, nothing in plain", async () => {
  w = await world();
  bob = await secureWith(w);
  w.m.handleInput("do NOT sell the shares");
  await until(() => bob.chat.some((c) => !c.self));
  expect(bob.chat.map((c) => c.text)).toContain("do NOT sell the shares");
  // The plaintext never appears on any wire line.
  const wire = w.irc.received.map((l) => l.raw).join("\n");
  expect(wire).not.toContain("do NOT sell");
  expect(wire).not.toContain("the shares");
  expect(leaks(w, "bob")).toEqual([]);
});

test("typing notices do not leak to an encrypted peer", async () => {
  w = await world();
  bob = await secureWith(w);
  // Simulate the user typing in the active (bob) DM.
  w.m.typed("secret plan");
  w.m.typed("secret plan a");
  await Bun.sleep(80);
  const tagmsgs = w.irc.received.filter((l) => l.command === "TAGMSG" && (l.params[0] ?? "").toLowerCase() === "bob");
  expect(tagmsgs.map((l) => l.raw)).toEqual([]);
  expect(leaks(w, "bob")).toEqual([]);
});

test("read markers do not leak to an encrypted peer", async () => {
  w = await world();
  bob = await secureWith(w);
  // A message arrives, then goose reads it (active + onNewLine). honk may send MARKREAD.
  w.m.handleInput("hi");
  w.m.setActive("alpha", STATUS());
  w.m.setActive("alpha", "bob");
  await Bun.sleep(80);
  const marks = w.irc.received.filter((l) => l.command === "MARKREAD" && (l.params[0] ?? "").toLowerCase() === "bob");
  expect(marks.map((l) => l.raw)).toEqual([]);
});
function STATUS() { return "*status"; }

test("/notice and /me to an encrypted peer never go in plain", async () => {
  w = await world();
  bob = await secureWith(w);
  w.m.handleInput("/notice bob psst here is the pin 1234");
  w.m.handleInput("/me leaks the pin 1234");
  await Bun.sleep(80);
  const wire = w.irc.received.map((l) => l.raw).join("\n");
  expect(wire).not.toContain("1234");
  // Plain NOTICE/PRIVMSG lines to bob: none.
  expect(leaks(w, "bob")).toEqual([]);
});

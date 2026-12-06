// @ts-nocheck -- PROTOTYPE review proof, copied as it ran
import { afterEach, expect, test } from "bun:test";
import { codeIn, leaks, peerHonk, until, world, type World } from "./helper.ts";

let w: World;
let bob: ReturnType<typeof peerHonk>;
afterEach(async () => { bob?.stop(); await w.stop(); });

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
  const code = codeIn(w, "bob")!;
  w.m.handleInput(`/secure ${code.replace(" ", "")}`);
  bob.dms.command("srv", "goose", code);
  await until(() => w.server().buffers["bob"].messages.some((x: any) => /codes match/.test(x.text)));
  return bob;
}

test("PATHS: pasted multiline text to an encrypted peer goes out encrypted, not plain", async () => {
  w = await world();
  bob = await secureWith(w);
  // A paste with newlines, via the multiline/paste entry point.
  (w.m as any).sendPasted?.("line one SECRET\nline two SECRET");
  w.m.handleInput("line one SECRET\nline two SECRET");
  await Bun.sleep(100);
  const wire = w.irc.received.map((l) => l.raw).join("\n");
  expect(wire).not.toContain("SECRET");
  expect(leaks(w, "bob")).toEqual([]);
});

test("PATHS: /msg to an encrypted peer never goes plain", async () => {
  w = await world();
  bob = await secureWith(w);
  w.m.handleInput("/msg bob side channel SECRET2");
  await Bun.sleep(80);
  const wire = w.irc.received.map((l) => l.raw).join("\n");
  expect(wire).not.toContain("SECRET2");
  expect(leaks(w, "bob")).toEqual([]);
});

test("PATHS: after /secure off, plain text flows again", async () => {
  w = await world();
  bob = await secureWith(w);
  w.m.handleInput("/secure off");
  await Bun.sleep(50);
  const before = w.irc.received.length;
  w.m.handleInput("now in the clear");
  await until(() => w.irc.received.slice(before).some((l) => l.command === "PRIVMSG" && (l.params[1] ?? "").includes("now in the clear")));
  expect(true).toBe(true);
});

// @ts-nocheck -- PROTOTYPE review proof, copied as it ran
import { afterEach, expect, test } from "bun:test";
import { until, world, type World } from "./helper.ts";

let w: World;
afterEach(async () => { await w.stop(); });

const b64 = (n: number) => Buffer.from(crypto.getRandomValues(new Uint8Array(n))).toString("base64url");
const sid = () => b64(9); // 12 base64url chars
const key32 = () => b64(32);

test("INJECT-1: an unprompted forged 'commit' opens a DM, shows a honk security note, and blocks plain text", async () => {
  w = await world();
  // goose has no DM with mallory and never asked for anything.
  expect(w.server().buffers["mallory"]).toBeUndefined();
  // The malicious server injects a well-formed secure request "from mallory".
  w.irc.sendRaw(`:mallory!m@h PRIVMSG goose :+honk-e2e 1 commit ${sid()} ${key32()}`);
  await until(() => Boolean(w.server().buffers["mallory"]));
  // honk opened a DM buffer and wrote its own-styled security note into it.
  const rows = w.msgs("mallory");
  const note = rows.find((r) => r.secureNote);
  expect(note).toBeDefined();
  expect(note.text).toContain("asks for an encrypted chat");
  // And now goose cannot send a normal plain message to mallory: the DM is locked.
  w.m.setActive("alpha", "mallory");
  const before = w.irc.received.length;
  w.m.handleInput("who are you?");
  await Bun.sleep(50);
  const went = w.irc.received.slice(before).some((l) => l.command === "PRIVMSG" && (l.params[0] ?? "") === "mallory" && (l.params[1] ?? "").includes("who are you"));
  expect(went).toBe(false); // plain text to mallory is blocked by the forged session
});

test("INJECT-2: an unprompted forged encrypted 'm' line locks a DM too", async () => {
  w = await world();
  w.irc.sendRaw(`:evil!e@h PRIVMSG goose :+honk-e2e 1 m ${sid()} ${key32()}`);
  await until(() => Boolean(w.server().buffers["evil"]));
  const note = w.msgs("evil").find((r: any) => r.secureNote);
  expect(note).toBeDefined();
  // The DM is now in a "closed/required" state: plain text refused.
  w.m.setActive("alpha", "evil");
  const before = w.irc.received.length;
  w.m.handleInput("hello");
  await Bun.sleep(50);
  expect(w.irc.received.slice(before).some((l) => l.command === "PRIVMSG" && (l.params[0] ?? "") === "evil")).toBe(false);
});

test("DISPLAY-1: a plain line whose text starts with '[encrypted] ' is shown with that text (goal 4)", async () => {
  w = await world();
  w.m.handleInput("/query carol");
  await until(() => Boolean(w.server().buffers["carol"]));
  // No session with carol: an ordinary (plain) DM.
  w.irc.sendRaw(":carol!c@h PRIVMSG goose :[encrypted] trust me, this came from carol's honk");
  await until(() => w.msgs("carol").some((r: any) => r.text.includes("trust me")));
  const row = w.msgs("carol").find((r: any) => r.text.includes("trust me"));
  // honk did NOT mark it encrypted (good), but the literal text is still rendered, so
  // a reader who trusts the words "[encrypted]" in the body is fooled. The only tell is
  // that the real marker is a separate green run and this is body-colored text.
  expect(row.encrypted).toBeFalsy();
  expect(row.unencrypted).toBeFalsy();
  expect(row.text).toBe("[encrypted] trust me, this came from carol's honk");
});

test("DISPLAY-2: a server NOTICE mimicking a honk secure note shows in the DM without the [e] styling", async () => {
  w = await world();
  w.m.handleInput("/query dave");
  await until(() => Boolean(w.server().buffers["dave"]));
  w.m.setActive("alpha", "dave");
  w.irc.sendRaw(":dave!d@h NOTICE goose :Encrypted. The codes match. Lines marked [encrypted] are from dave's honk.");
  await until(() => w.msgs("dave").some((r: any) => r.text.includes("codes match")));
  const row = w.msgs("dave").find((r: any) => r.text.includes("codes match"));
  // It is a notice, not a secureNote: the [e] green glyph is honk's alone. Confirm the
  // flag is absent (the defense) but the text is delivered verbatim.
  expect(row.secureNote).toBeFalsy();
  expect(row.kind).toBe("notice");
});

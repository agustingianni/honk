/**
 * /ignore over a connection (#361): the lines of someone you ignore do not show, are not
 * unread, do not notify and open no Buffer, live, in History and from the Log. The Log
 * still keeps them, so /unignore loses nothing.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { DEFAULT_LOG_SETTINGS, type Log, openLog } from "../log/log.ts";
import type { MentionEvent } from "../notify.ts";
import { tempDir } from "../testTempDir.ts";
import { findBuffer } from "./buffers.ts";

let irc: FakeIrcd;
let m: IrcManager;
let log: Log;
let configPath: string;
let notified: MentionEvent[];

const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
const buffer = (name: string) => findBuffer(server(), name);
const texts = (name: string) => buffer(name)?.messages.map((x) => x.text) ?? [];
/** Waits for the snapshot, which the manager updates in a microtask. */
const settle = () => Bun.sleep(0);
const config = () => JSON.parse(readFileSync(configPath, "utf-8")) as { servers: { ignore?: string[] }[] };

/** Starts honk on fakeircd, in #honk, ignoring `ignore`. */
async function start(ignore: string[], o: { silenceLimit?: number } = {}) {
  irc = await FakeIrcd.start({ network: "alpha" });
  if (o.silenceLimit !== undefined) irc.silenceLimit = o.silenceLimit;
  const dir = tempDir("ignore");
  log = openLog(join(dir, "logs.db"), DEFAULT_LOG_SETTINGS).log!;
  configPath = join(dir, "config.json");
  writeFileSync(configPath, `{\n  "servers": [\n    { "id": "alpha", "host": "127.0.0.1", "ignore": ${JSON.stringify(ignore)} }\n  ]\n}\n`);
  m = new IrcManager({ log, configPath });
  notified = [];
  m.onMention((event) => void notified.push(event));
  m.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#honk"], autoConnect: false, ignore });
  await m.connectServer("alpha");
  await until(() => (buffer("#honk")?.users ?? []).some((u) => u.nick === "goose"));
  // Off #honk, so its lines are unread.
  m.setActive("alpha", STATUS_BUFFER);
}

/** The Log's chat lines of a Buffer, as "nick: text". */
function logged(name: string): string[] {
  log.flush();
  return log
    .scrollback("alpha", name)
    .filter((r) => r.kind === "message")
    .map((r) => `${r.nick}: ${r.text}`);
}

beforeEach(() => {
  irc = undefined as unknown as FakeIrcd;
});

afterEach(async () => {
  m?.disconnectAll();
  log?.close();
  await irc?.stop();
});

test("a channel line of someone you ignore does not show, is not unread or a Mention, and does not notify; the Log keeps it", async () => {
  await start(["spambot"]);
  irc.say("spambot", "#honk", "goose: buy now");
  irc.say("alice", "#honk", "hi");
  await until(() => texts("#honk").includes("hi"));
  expect(texts("#honk")).not.toContain("goose: buy now");
  expect(buffer("#honk")!.unread).toBe(1);
  expect(buffer("#honk")!.hasMention).toBe(false);
  expect(notified).toEqual([]);
  expect(logged("#honk")).toEqual(["spambot: goose: buy now", "alice: hi"]);
});

test("a DM from someone you ignore opens no Buffer; the Log keeps it, so /unignore shows it", async () => {
  await start(["SpamBot"]);
  irc.say("spambot", "goose", "buy now");
  irc.say("alice", "#honk", "after");
  await until(() => texts("#honk").includes("after"));
  expect(buffer("spambot")).toBeUndefined();
  expect(notified).toEqual([]);
  expect(logged("spambot")).toEqual(["spambot: buy now"]);

  // Opened by hand while ignored, the DM shows no line from the Log either.
  m.handleInput("/msg spambot");
  await settle();
  expect(texts("spambot")).toEqual([]);
  m.handleInput("/close");
  await settle();
  m.runCommandOn("alpha", "/unignore spambot");
  await settle();
  m.handleInput("/msg spambot");
  await settle();
  expect(texts("spambot")).toEqual(["buy now"]);
});

test("*!*@host ctcp drops a CTCP query from that host with no reply, but not its messages", async () => {
  await start(["*!*@1.2.3.4 ctcp"]);
  irc.sendRaw(":bob!b@1.2.3.4 PRIVMSG goose :\x01VERSION\x01");
  irc.sendRaw(":bob!b@1.2.3.4 PRIVMSG #honk :still here");
  irc.sendRaw(":carol!c@5.6.7.8 PRIVMSG goose :\x01VERSION\x01");
  await irc.waitFor((l) => l.command === "NOTICE" && l.params[0] === "carol");
  await until(() => texts("#honk").includes("still here"));
  expect(irc.received.filter((l) => l.command === "NOTICE" && l.params[0] === "bob")).toEqual([]);
});

test("joins, parts, quits, nick changes and invites of someone you ignore do not show; the user list still follows them", async () => {
  await start(["spambot"]);
  irc.sendRaw(":spambot!s@h JOIN #honk");
  irc.sendRaw(":spambot!s@h NICK spambot");
  irc.sendRaw(":spambot!s@h INVITE goose #spam");
  irc.sendRaw(":dave!d@h JOIN #honk");
  await until(() => texts("#honk").some((t) => t.includes("dave")));
  expect(buffer("#honk")!.users.some((u) => u.nick === "spambot")).toBe(true);
  irc.sendRaw(":spambot!s@h PART #honk :bye");
  irc.sendRaw(":dave!d@h PART #honk :bye");
  await until(() => !buffer("#honk")!.users.some((u) => u.nick === "dave"));
  expect(buffer("#honk")!.users.some((u) => u.nick === "spambot")).toBe(false);
  const all = Object.values(server().buffers).flatMap((b) => b.messages.map((x) => x.text));
  expect(all.filter((t) => t.includes("spambot") || t.includes("#spam"))).toEqual([]);
});

test("History lines of someone you ignore do not show; the Log keeps them", async () => {
  await start(["*!*@spam.net"]);
  const at = (s: number) => new Date(Date.now() - 60_000 + s * 1000).toISOString();
  irc.sendRaw(":fake.irc BATCH +h1 chathistory #honk");
  irc.sendRaw(`@batch=h1;time=${at(1)};msgid=h1 :spambot!s@spam.net PRIVMSG #honk :old spam`);
  irc.sendRaw(`@batch=h1;time=${at(2)};msgid=h2 :alice!a@h PRIVMSG #honk :old hello`);
  irc.sendRaw(":fake.irc BATCH -h1");
  await until(() => texts("#honk").includes("old hello"));
  expect(texts("#honk")).not.toContain("old spam");
  expect(logged("#honk")).toEqual(["spambot: old spam", "alice: old hello"]);
});

test("a line of yours is never ignored, even by a mask that matches you", async () => {
  await start(["*"]);
  m.setActive("alpha", "#honk");
  m.handleInput("hello all");
  await settle();
  irc.say("alice", "#honk", "hidden");
  await until(() => logged("#honk").includes("alice: hidden"));
  expect(texts("#honk")).toContain("hello all");
  expect(texts("#honk")).not.toContain("hidden");
});

test("/ignore adds an entry and saves it in the config; /ignore lists; /unignore removes it", async () => {
  await start([]);
  m.setActive("alpha", "#honk");
  m.handleInput("/ignore *!*@1.2.3.4 ctcp");
  await settle();
  m.handleInput("/ignore Spambot");
  await settle();
  expect(config().servers[0]!.ignore).toEqual(["*!*@1.2.3.4 ctcp", "Spambot"]);
  expect(texts("#honk").slice(-4)).toEqual([
    "Ignoring *!*@1.2.3.4 on alpha: ctcp.",
    `Saved in ${configPath}.`,
    "Ignoring Spambot on alpha: all their lines.",
    `Saved in ${configPath}.`,
  ]);
  // A new /ignore of the same mask changes its types.
  m.handleInput("/ignore spambot msgs joins");
  await settle();
  m.handleInput("/ignore");
  await settle();
  expect(texts("#honk").slice(-3)).toEqual(["You ignore on alpha:", "*!*@1.2.3.4 ctcp", "spambot msgs joins"]);
  irc.say("spambot", "#honk", "now hidden");
  irc.say("alice", "#honk", "shown");
  await until(() => texts("#honk").includes("shown"));
  expect(texts("#honk")).not.toContain("now hidden");

  m.handleInput("/unignore SPAMBOT");
  await settle();
  expect(config().servers[0]!.ignore).toEqual(["*!*@1.2.3.4 ctcp"]);
  irc.say("spambot", "#honk", "back");
  await until(() => texts("#honk").includes("back"));

  m.handleInput("/unignore nobody");
  await settle();
  expect(texts("#honk").at(-1)).toBe("nobody is not on your ignore list for alpha. Type /ignore to see the list.");
  m.handleInput("/ignore bob shouts");
  await settle();
  expect(texts("#honk").at(-1)).toBe(
    'Unknown type "shouts". The types are: msgs, notices, ctcp, joins, invites. Usage: /ignore [-server] [nick|mask] [types...]',
  );
});

test("a server not in the config keeps its list until honk quits, and /save takes it there", async () => {
  await start([]);
  writeFileSync(configPath, '{ "servers": [] }\n');
  m.setActive("alpha", "#honk");
  m.handleInput("/ignore spambot");
  await settle();
  expect(texts("#honk").at(-1)).toBe(`Until honk quits: alpha is not in ${configPath}.\nTo add it there, with this list, type:\n  /save`);
  m.handleInput("/save");
  await settle();
  expect(config().servers[0]!.ignore).toEqual(["spambot"]);
});

test("/ignore -server sends SILENCE when the server has it, and /unignore takes it back", async () => {
  await start([], { silenceLimit: 15 });
  m.setActive("alpha", "#honk");
  const added = irc.waitFor((l) => l.command === "SILENCE");
  m.handleInput("/ignore -server spambot");
  await settle();
  expect((await added).params).toEqual(["+spambot!*@*"]);
  expect(texts("#honk").at(-1)).toBe("Asked alpha to drop their messages too (SILENCE spambot!*@*), until you disconnect.");
  const removed = irc.waitFor((l) => l.command === "SILENCE" && l.params[0]!.startsWith("-"));
  m.handleInput("/unignore spambot");
  await settle();
  expect((await removed).params).toEqual(["-spambot!*@*"]);
});

test("/ignore -server on a server without SILENCE says so, and honk still hides the lines", async () => {
  await start([]);
  m.setActive("alpha", "#honk");
  m.handleInput("/ignore spambot -server");
  await settle();
  expect(texts("#honk").at(-1)).toBe("alpha has no SILENCE, so only honk hides their lines.");
  expect(config().servers[0]!.ignore).toEqual(["spambot"]);
  expect(irc.received.some((l) => l.command === "SILENCE")).toBe(false);
});

test("a buffer loading from the Log reads past a long run of ignored lines", async () => {
  await start(["spambot"]);
  const t0 = Date.now() - 3_600_000;
  const add = (nick: string, text: string, i: number) =>
    log.add("alpha", { name: "carol", kind: "dm" }, { kind: "message", nick, text, time: t0 + i, timeFromServer: false });
  add("carol", "first", 0);
  for (let i = 1; i <= 2500; i++) add("spambot", `spam ${i}`, i);
  add("carol", "last", 2501);
  log.flush();
  m.handleInput("/msg carol");
  await settle();
  expect(texts("carol")).toEqual(["first", "last"]);
});

test("/ignore -server refuses types, and a new entry for a silenced mask takes the SILENCE back", async () => {
  await start([], { silenceLimit: 15 });
  m.setActive("alpha", "#honk");
  m.handleInput("/ignore -server spambot ctcp");
  await settle();
  expect(texts("#honk").at(-1)).toBe("-server drops all their messages, notices and invites, so give it no types.");
  expect(config().servers[0]!.ignore).toEqual([]);
  m.handleInput("/ignore -server spambot");
  await irc.waitFor((l) => l.command === "SILENCE");
  const removed = irc.waitFor((l) => l.command === "SILENCE" && l.params[0]!.startsWith("-"));
  m.handleInput("/ignore SpamBot ctcp");
  expect((await removed).params).toEqual(["-SpamBot!*@*"]);
  expect(config().servers[0]!.ignore).toEqual(["SpamBot ctcp"]);
});

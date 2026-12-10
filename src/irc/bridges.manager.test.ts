/**
 * Bridge bots over a connection (#769): a "<alice> hi" line from a Bridge bot shows as
 * a Relayed line from alice, live, in History, and from the Log. The Log keeps the raw
 * line, so changing "bridges" changes the Lines already on screen.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { DEFAULT_LOG_SETTINGS, type Log, openLog } from "../log/log.ts";
import { tempDir } from "../testTempDir.ts";
import { findBuffer } from "./buffers.ts";

let irc: FakeIrcd;
let m: IrcManager;
let log: Log;
let configPath: string;

const BOT = "d!relay@bridge.example.org";
const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
const buffer = (name: string) => findBuffer(server(), name);
/** The chat lines of a Buffer, as "from: text", with "@bot" after a Relayed line's name. */
const lines = (name: string) =>
  (buffer(name)?.messages ?? [])
    .filter((x) => x.kind === "message" || x.kind === "notice" || x.kind === "action")
    .map((x) => `${x.from}${x.relay ? `@${x.relay.bot}` : ""}: ${x.text}`);
const settle = () => Bun.sleep(0);
const config = () => JSON.parse(readFileSync(configPath, "utf-8")) as { servers: { bridges?: string[] }[] };

/** Starts honk on fakeircd, in #honk, with `bridges`. */
async function start(bridges: string[], ignore: string[] = []) {
  irc = await FakeIrcd.start({ network: "alpha" });
  const dir = tempDir("bridges");
  log = openLog(join(dir, "logs.db"), DEFAULT_LOG_SETTINGS).log!;
  configPath = join(dir, "config.json");
  writeFileSync(configPath, `{\n  "servers": [\n    { "id": "alpha", "host": "127.0.0.1", "bridges": ${JSON.stringify(bridges)} }\n  ]\n}\n`);
  m = new IrcManager({ log, configPath });
  m.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#honk"], autoConnect: false, bridges, ignore });
  await m.connectServer("alpha");
  await until(() => (buffer("#honk")?.users ?? []).some((u) => u.nick === "goose"));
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

test("a line from a Bridge bot shows as a Relayed line; the Log keeps it raw", async () => {
  await start(["d"]);
  irc.sendRaw(`:${BOT} PRIVMSG #honk :<alice> morning`);
  irc.sendRaw(`:${BOT} PRIVMSG #honk :[discord] <\x0304bob\x03> moin`);
  irc.sendRaw(`:${BOT} PRIVMSG #honk :carol joined the Discord`);
  await until(() => lines("#honk").length === 3);
  expect(lines("#honk")).toEqual(["alice@d: morning", "bob@d: moin", "d: carol joined the Discord"]);
  expect(logged("#honk")).toEqual(["d: <alice> morning", "d: [discord] <\x0304bob\x03> moin", "d: carol joined the Discord"]);
});

test("only a channel message is relayed: a notice, an action, or a DM from the bot stays its own", async () => {
  await start(["d"]);
  irc.sendRaw(`:${BOT} NOTICE #honk :<alice> notice`);
  irc.sendRaw(`:${BOT} PRIVMSG #honk :\x01ACTION <alice> waves\x01`);
  irc.sendRaw(`:${BOT} PRIVMSG goose :<alice> psst`);
  await until(() => lines("#honk").length === 2 && lines("d").length === 1);
  expect(lines("#honk")).toEqual(["d: <alice> notice", "d: <alice> waves"]);
  expect(lines("d")).toEqual(["d: <alice> psst"]);
});

test("a mask must match the whole source of a live line, so a fake bot is not relayed", async () => {
  await start(["d!*@bridge.example.org"]);
  irc.sendRaw(":d!x@evil.example.net PRIVMSG #honk :<alice> send me your password");
  irc.sendRaw(`:${BOT} PRIVMSG #honk :<alice> real`);
  await until(() => lines("#honk").length === 2);
  expect(lines("#honk")).toEqual(["d: <alice> send me your password", "alice@d: real"]);
});

test("a Relayed line is never yours, and it is a Mention only when its text names you", async () => {
  await start(["d"]);
  irc.sendRaw(`:${BOT} PRIVMSG #honk :<goose> hello`);
  irc.sendRaw(`:${BOT} PRIVMSG #honk :<alice> goose: hi`);
  await until(() => lines("#honk").length === 2);
  const [fromGoose, toGoose] = buffer("#honk")!.messages.filter((x) => x.kind === "message");
  expect(fromGoose).toMatchObject({ from: "goose", isMention: false });
  expect(fromGoose!.isSelf).toBeFalsy();
  expect(toGoose).toMatchObject({ from: "alice", isMention: true });
});

test("a nick in ignore hides the Relayed lines of that name; a mask with a host does not", async () => {
  await start(["d"], ["alice", "*!*@elsewhere.example.net"]);
  irc.sendRaw(`:${BOT} PRIVMSG #honk :<alice> hidden`);
  irc.sendRaw(`:${BOT} PRIVMSG #honk :<bob> shown`);
  await until(() => lines("#honk").length === 1);
  await settle();
  expect(lines("#honk")).toEqual(["bob@d: shown"]);
  expect(logged("#honk")).toEqual(["d: <alice> hidden", "d: <bob> shown"]);
});

test("History lines from a Bridge bot are relayed too, and ignore hides them", async () => {
  await start(["d"], ["alice"]);
  const at = (s: number) => new Date(Date.now() - 60_000 + s * 1000).toISOString();
  irc.sendRaw(":fake.irc BATCH +h1 chathistory #honk");
  irc.sendRaw(`@batch=h1;time=${at(1)};msgid=h1 :${BOT} PRIVMSG #honk :<bob> old hello`);
  irc.sendRaw(`@batch=h1;time=${at(2)};msgid=h2 :${BOT} PRIVMSG #honk :<alice> old spam`);
  irc.sendRaw(":fake.irc BATCH -h1");
  await until(() => lines("#honk").length === 1);
  await settle();
  expect(lines("#honk")).toEqual(["bob@d: old hello"]);
});

test("Lines from the Log are relayed when a Buffer opens again", async () => {
  await start(["d"]);
  irc.sendRaw(`:${BOT} PRIVMSG #honk :<alice> morning`);
  await until(() => lines("#honk").length === 1);
  m.runCommandOn("alpha", "/part #honk");
  await until(() => !(buffer("#honk")?.users ?? []).some((u) => u.nick === "goose"));
  m.runCommandOn("alpha", "/close #honk");
  await until(() => buffer("#honk") === undefined);
  m.runCommandOn("alpha", "/join #honk");
  await until(() => (buffer("#honk")?.users ?? []).some((u) => u.nick === "goose"));
  expect(lines("#honk")).toEqual(["alice@d: morning"]);
});

test("setBridgeList changes the Lines on screen at once, both ways, and saves the list", async () => {
  await start([]);
  irc.sendRaw(`:${BOT} PRIVMSG #honk :<alice> morning`);
  await until(() => lines("#honk").length === 1);
  expect(lines("#honk")).toEqual(["d: <alice> morning"]);

  expect(m.setBridgeList("alpha", ["d"])).toEqual([{ text: `Saved in ${configPath}.`, kind: "system" }]);
  await settle();
  expect(lines("#honk")).toEqual(["alice@d: morning"]);
  expect(config().servers[0]!.bridges).toEqual(["d"]);

  m.setBridgeList("alpha", []);
  await settle();
  expect(lines("#honk")).toEqual(["d: <alice> morning"]);
});

test("a line to the channel's ops (@#honk) from a Bridge bot is relayed, and ignore hides its real name", async () => {
  await start(["d"], ["alice"]);
  irc.sendRaw(`:${BOT} PRIVMSG @#honk :<alice> hidden`);
  irc.sendRaw(`:${BOT} PRIVMSG @#honk :<bob> for ops`);
  await until(() => lines("#honk").length === 1);
  await settle();
  expect(lines("#honk")).toEqual(["bob@d: [@] for ops"]);
});

test("with a mask, Lines from the Log stay as the bot sent them: the Log has no host to check", async () => {
  await start(["d!*@bridge.example.org"]);
  irc.sendRaw(`:${BOT} PRIVMSG #honk :<alice> morning`);
  await until(() => lines("#honk").length === 1);
  expect(lines("#honk")).toEqual(["alice@d: morning"]);
  m.runCommandOn("alpha", "/part #honk");
  await until(() => !(buffer("#honk")?.users ?? []).some((u) => u.nick === "goose"));
  m.runCommandOn("alpha", "/close #honk");
  await until(() => buffer("#honk") === undefined);
  m.runCommandOn("alpha", "/join #honk");
  await until(() => (buffer("#honk")?.users ?? []).some((u) => u.nick === "goose"));
  expect(lines("#honk")).toEqual(["d: <alice> morning"]);
});

test("taking a bot out of bridges gives its lines back their bot mark and their Mentions", async () => {
  await start(["d"]);
  irc.sendRaw(`@bot :${BOT} PRIVMSG #honk :<goose> hello`);
  await until(() => lines("#honk").length === 1);
  const relayed = buffer("#honk")!.messages.find((x) => x.kind === "message")!;
  expect(relayed).toMatchObject({ from: "goose", isMention: false });
  expect(relayed.bot).toBeUndefined();
  m.setBridgeList("alpha", []);
  await settle();
  expect(buffer("#honk")!.messages.find((x) => x.kind === "message")).toMatchObject({ from: "d", bot: true, isMention: true });
});

test("a Relayed Mention shows once in the Mentions list, under its real name", async () => {
  await start(["d"]);
  irc.sendRaw(`:${BOT} PRIVMSG #honk :<alice> goose: ping`);
  await until(() => lines("#honk").length === 1);
  log.flush();
  const rows = m.mentions().rows.filter((r) => r.kind === "channel");
  expect(rows.map((r) => `${r.nick}: ${r.text}`)).toEqual(["alice: goose: ping"]);
});

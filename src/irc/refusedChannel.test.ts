import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { findBuffer } from "./buffers.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";

/**
 * A channel honk joins by itself at connect (from the config or state.json) that the
 * server refuses: it opens dimmed, with the error in it, and closing it stops honk
 * joining it, so it leaves state.json too.
 */

let irc: FakeIrcd;
let m: IrcManager;
const ID = "127.0.0.1";
const server = () => m.getSnapshot().servers.find((s) => s.id === ID);
const texts = (buffer: string) => findBuffer(server(), buffer)?.messages.map((x) => x.text) ?? [];
/** The JOIN lines that named `channel`: honk sends "JOIN #honk,#locked" as one. */
const joinsOf = (channel: string) =>
  irc.received.filter((l) => l.command === "JOIN" && l.params[0]?.split(",").includes(channel)).length;
const KEY_ERROR = "Can't join #locked: it needs a key. Type /join #locked <key>.";

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "Wargames" });
  irc.setKey("#locked", "sekrit");
  m = new IrcManager();
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

/** honk starts with a server saved in state.json, with `channels`, and connects it. */
function start(channels: string[]): void {
  const config = { id: ID, host: ID, port: irc.port, tls: false, nick: "goose", channels, autoConnect: true };
  m.addServer(config, [], {}, "remembered");
}

/** honk starts with #honk and #locked saved, and the server refuses #locked. */
async function startSaved(): Promise<void> {
  start(["#honk", "#locked"]);
  await until(() => texts("#locked").includes(KEY_ERROR));
}

test("a saved channel the server refuses opens dimmed, with the error in it, not in the channel on screen", async () => {
  await startSaved();
  expect(findBuffer(server(), "#locked")?.kicked).toBe(true);
  expect(texts("#honk")).not.toContain(KEY_ERROR);
  expect(texts(STATUS_BUFFER)).not.toContain(KEY_ERROR);
  // Still saved: the next start tries it again.
  expect(m.rememberedServers()[0]?.channels).toEqual(["#honk", "#locked"]);
});

test("a reconnect does not try it again", async () => {
  await startSaved();
  expect(joinsOf("#locked")).toBe(1);
  irc.drop();
  await until(() => joinsOf("#honk") === 2);
  await until(() => server()?.status === "connected");
  await irc.synced();
  expect(joinsOf("#locked")).toBe(1);
});

test.each(["/part #locked", "/close #locked"])("%s stops honk joining it, and state.json drops it", async (command) => {
  await startSaved();
  m.runCommandOn(ID, command);
  await Bun.sleep(0); // the snapshot comes in a microtask
  expect(findBuffer(server(), "#locked")).toBeUndefined();
  expect(m.rememberedServers()[0]?.channels).toEqual(["#honk"]);
});

test("refused for a key, it asks for the key: a /join with none fails again", async () => {
  await startSaved();
  expect(findBuffer(server(), "#locked")?.needsKey).toBe(true);
  m.setActive(ID, "#locked");
  expect(m.handleInput("hello")).toBe("refused");
  await Bun.sleep(0); // the snapshot comes in a microtask
  expect(texts("#locked").at(-1)).toBe("You are not in #locked. Type /join #locked <key> to join.");
  // /join alone fails again, and the buffer still asks for the key.
  m.handleInput("/join");
  await until(() => texts("#locked").filter((t) => t === KEY_ERROR).length === 2);
  expect(findBuffer(server(), "#locked")?.needsKey).toBe(true);
});

test("refused for a key and then banned, it stops asking for the key", async () => {
  await startSaved();
  irc.ban("#locked");
  m.runCommandOn(ID, "/join #locked sekrit", "#locked");
  await until(() => findBuffer(server(), "#locked")?.needsKey === false);
  expect(findBuffer(server(), "#locked")?.kicked).toBe(true);
});

test("/join with the key from its buffer joins it, and it no longer asks for a key", async () => {
  await startSaved();
  m.runCommandOn(ID, "/join #locked sekrit", "#locked");
  await until(() => findBuffer(server(), "#locked")?.kicked === false);
  expect(findBuffer(server(), "#locked")?.users.length).toBeGreaterThan(0);
  expect(findBuffer(server(), "#locked")?.needsKey).toBe(false);
});

test("a /join the server refuses opens no buffer: the error shows where you are", async () => {
  start(["#honk"]);
  await until(() => (findBuffer(server(), "#honk")?.users.length ?? 0) > 0);
  m.runCommandOn(ID, "/join #locked", "#honk");
  await until(() => texts("#honk").includes(KEY_ERROR));
  expect(findBuffer(server(), "#locked")).toBeUndefined();
});

test("a ban opens it dimmed too, and asks for no key", async () => {
  irc.ban("#banned");
  start(["#honk", "#banned"]);
  await until(() => findBuffer(server(), "#banned")?.kicked === true);
  expect(texts("#banned")).toEqual(["Can't join #banned: you are banned from it."]);
  expect(findBuffer(server(), "#banned")?.needsKey).toBe(false);
});

test("a saved channel honk does not send (past CHANLIMIT) opens no buffer: the error shows in *status", async () => {
  // CHANLIMIT=#:1: honk joins #honk, and never sends the JOIN for #locked.
  irc.chanlimit = "#:1";
  start(["#honk", "#locked"]);
  await until(() => texts(STATUS_BUFFER).some((t) => t.startsWith("Can't join #locked")));
  expect(findBuffer(server(), "#locked")).toBeUndefined();
});

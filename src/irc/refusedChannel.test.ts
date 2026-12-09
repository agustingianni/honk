import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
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
const texts = (buffer: string) => server()?.buffers[buffer]?.messages.map((x) => x.text) ?? [];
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

/** honk starts with a server saved in state.json whose channels are #honk and #locked. */
async function startSaved(): Promise<void> {
  const config = { id: ID, host: ID, port: irc.port, tls: false, nick: "goose", channels: ["#honk", "#locked"], autoConnect: true };
  m.addServer(config, [], {}, "remembered");
  await until(() => texts("#locked").includes(KEY_ERROR));
}

test("a saved channel the server refuses opens dimmed, with the error in it, not in the channel on screen", async () => {
  await startSaved();
  expect(server()?.buffers["#locked"]?.kicked).toBe(true);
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

test("/part or /close of it stops honk joining it, and state.json drops it", async () => {
  for (const command of ["/part #locked", "/close #locked"]) {
    await startSaved();
    m.runCommandOn(ID, command);
    await Bun.sleep(0); // the snapshot comes in a microtask
    expect(server()?.buffers["#locked"]).toBeUndefined();
    expect(m.rememberedServers()[0]?.channels).toEqual(["#honk"]);
    m.disconnectAll();
    m = new IrcManager();
  }
});

test("/join with the key from its buffer joins it", async () => {
  await startSaved();
  m.runCommandOn(ID, "/join #locked sekrit", "#locked");
  await until(() => server()?.buffers["#locked"]?.kicked === false);
  expect(server()?.buffers["#locked"]?.users.length).toBeGreaterThan(0);
});

test("a /join the server refuses opens no buffer: the error shows where you are", async () => {
  const config = { id: ID, host: ID, port: irc.port, tls: false, nick: "goose", channels: ["#honk"], autoConnect: true };
  m.addServer(config, [], {}, "remembered");
  await until(() => (server()?.buffers["#honk"]?.users.length ?? 0) > 0);
  m.runCommandOn(ID, "/join #locked", "#honk");
  await until(() => texts("#honk").includes(KEY_ERROR));
  expect(server()?.buffers["#locked"]).toBeUndefined();
});

test("a ban opens it dimmed too", async () => {
  irc.ban("#banned");
  const config = { id: ID, host: ID, port: irc.port, tls: false, nick: "goose", channels: ["#honk", "#banned"], autoConnect: true };
  m.addServer(config, [], {}, "remembered");
  await until(() => server()?.buffers["#banned"]?.kicked === true);
  expect(texts("#banned")).toEqual(["Can't join #banned: you are banned from it."]);
});

test("a saved channel honk does not send (past CHANLIMIT) opens no buffer: the error shows in *status", async () => {
  // CHANLIMIT=#:1: honk joins #honk, and never sends the JOIN for #locked.
  irc.chanlimit = "#:1";
  const config = { id: ID, host: ID, port: irc.port, tls: false, nick: "goose", channels: ["#honk", "#locked"], autoConnect: true };
  m.addServer(config, [], {}, "remembered");
  await until(() => texts(STATUS_BUFFER).some((t) => t.startsWith("Can't join #locked")));
  expect(server()?.buffers["#locked"]).toBeUndefined();
});

import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { tempDir } from "../testTempDir.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";

/** /save: copies the current server into the config file (docs/adr/0006). */

let irc: FakeIrcd;
let m: IrcManager;
let path: string;

const ID = "127.0.0.1";
const server = (id: string) => m.getSnapshot().servers.find((s) => s.id === id);
const texts = (id: string, buffer = STATUS_BUFFER) => server(id)?.buffers[buffer]?.messages.map((x) => x.text) ?? [];
/** Waits for the snapshot, which the manager updates in a microtask. */
const settle = () => Bun.sleep(0);
const saved = () => JSON.parse(readFileSync(path, "utf-8")) as { servers?: unknown[]; theme?: string };

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "Wargames" });
  path = join(tempDir("save"), "config.json");
  writeFileSync(path, `{\n  "theme": "nord"\n}\n`);
  m = new IrcManager({ configPath: path });
  m.initWelcome();
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

test("/save writes the server with its channels, then honk no longer remembers it in state.json", async () => {
  m.handleInput(`/connect -notls 127.0.0.1 ${irc.port} #honk`);
  await until(() => Boolean(server(ID)?.buffers["#honk"]));
  expect(m.rememberedServers()).toHaveLength(1);
  const nick = server(ID)!.nick;
  m.runCommandOn(ID, "/save");
  await settle();
  const entry = { id: ID, name: "Wargames", host: ID, port: irc.port, tls: false, nick, channels: ["#honk"] };
  expect(saved()).toEqual({ servers: [entry], theme: "nord" });
  expect(texts(ID).slice(-3)).toEqual([
    `Saved 127.0.0.1 to ${path}:`,
    `{ "id": "127.0.0.1", "name": "Wargames", "host": "127.0.0.1", "port": ${irc.port}, "tls": false, "nick": "${nick}", "channels": ["#honk"] }`,
    'To log in with a password, add "password" to it there.',
  ]);
  expect(m.rememberedServers()).toEqual([]);

  m.runCommandOn(ID, "/save");
  await settle();
  expect(texts(ID).at(-1)).toBe(`127.0.0.1 is already in ${path}. Edit it there.`);
  expect(saved().servers).toHaveLength(1);
});

test("/save keeps a pin from /connect -fingerprint, so the next start trusts it too (#180)", async () => {
  const secure = await FakeIrcd.start({ network: "Wargames", tls: true });
  try {
    const pin = secure.certFingerprint!;
    m.handleInput(`/connect 127.0.0.1 ${secure.port} -fingerprint ${pin}`);
    const id = () => m.getSnapshot().servers.find((s) => s.config.host === ID && s.config.port === secure.port)?.id;
    await until(() => id() !== undefined && server(id()!)?.status === "connected");
    m.runCommandOn(id()!, "/save");
    await settle();
    expect(saved().servers).toEqual([expect.objectContaining({ host: ID, port: secure.port, tlsFingerprint: pin })]);
    // The config holds the pin now: a command no longer changes it.
    const other = "6C:BA:6D:CD:E5:AB:D0:54:7F:7A:A8:64:8D:84:76:76:EC:53:1F:4A:C7:0B:76:CE:34:03:05:B8:2D:E5:F2:A2";
    m.runCommandOn(id()!, `/trust ${other}`);
    await settle();
    expect(texts(id()!).at(-1)).toStartWith(`Your config trusts the certificate ${pin}`);
  } finally {
    m.disconnectAll();
    await secure.stop();
  }
});

test("/save on a file that is not JSON writes nothing and says why", async () => {
  writeFileSync(path, "{ oops");
  m.addServer({ id: "x", host: ID, port: irc.port, tls: false, nick: "goose", autoConnect: false });
  m.runCommandOn("x", "/save");
  await settle();
  expect(texts("x").at(-1)).toStartWith(`Could not save 127.0.0.1 to ${path}: `);
  expect(readFileSync(path, "utf-8")).toBe("{ oops");
});

test("/save on the welcome screen has no server to save", async () => {
  m.handleInput("/save");
  await settle();
  const active = m.getSnapshot().active!;
  expect(texts(active.serverId).at(-1)).toBe("There is no server to save here.");
});

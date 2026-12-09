import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { tempDir } from "../testTempDir.ts";
import { loadConfig } from "../config.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { findBuffer } from "./buffers.ts";

/** /save: copies the current server into the config file (docs/adr/0006). */

let irc: FakeIrcd;
let m: IrcManager;
let path: string;

const ID = "127.0.0.1";
const server = (id: string) => m.getSnapshot().servers.find((s) => s.id === id);
const texts = (id: string, buffer = STATUS_BUFFER) => findBuffer(server(id), buffer)?.messages.map((x) => x.text) ?? [];
/** Waits for the snapshot, which the manager updates in a microtask. */
const settle = () => Bun.sleep(0);
const modeOf = (p: string) => statSync(p).mode & 0o777;
const saved = () => JSON.parse(readFileSync(path, "utf-8")) as { servers?: unknown[]; theme?: string };

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "Wargames" });
  path = join(tempDir("save"), "config.json");
  writeFileSync(path, `{\n  "theme": "nord"\n}\n`);
  chmodSync(path, 0o644);
  m = new IrcManager({ configPath: path });
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

test("/save writes the server with its channels, then honk no longer remembers it in state.json", async () => {
  m.handleInput(`/connect -notls 127.0.0.1 ${irc.port} #honk`);
  await until(() => Boolean(findBuffer(server(ID), "#honk")));
  expect(m.rememberedServers()).toHaveLength(1);
  const nick = server(ID)!.nick;
  m.runCommandOn(ID, "/save");
  await settle();
  const entry = { id: ID, name: "Wargames", host: ID, port: irc.port, tls: false, nick, channels: { "#honk": {} } };
  expect(saved()).toEqual({ servers: [entry], theme: "nord" });
  // One line, without the JSON. No login: no "password" key, and the file keeps its mode.
  expect(texts(ID).at(-1)).toBe(`Saved Wargames to ${path}.`);
  expect(texts(ID).join("\n")).not.toContain('"id"');
  expect(modeOf(path).toString(8)).toBe("644");
  expect(m.rememberedServers()).toEqual([]);

  m.runCommandOn(ID, "/save");
  await settle();
  expect(texts(ID).at(-1)).toBe(`Wargames in ${path} is already up to date.`);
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
  expect(m.getSnapshot().notices.at(-1)?.text).toBe("There is no server to save here.");
});

const PASSWORD = "correct-horse-7351";

test("/save after /register writes the login, and a fresh honk started from the file logs in (#413)", async () => {
  irc.accountRegistration = "";
  m.handleInput(`/connect -notls 127.0.0.1 ${irc.port} #honk`);
  await until(() => Boolean(findBuffer(server(ID), "#honk")));
  const nick = server(ID)!.nick;
  m.setActive(ID, STATUS_BUFFER);
  m.runCommandOn(ID, `/register * ${PASSWORD}`);
  await until(() => texts(ID).includes("Type /save to log in at every start."));
  // Remembered servers in state.json never hold the password.
  expect(m.rememberedServers()).toHaveLength(1);
  expect(JSON.stringify(m.rememberedServers())).not.toContain(PASSWORD);

  m.runCommandOn(ID, "/save");
  await settle();
  const login = { username: nick, password: PASSWORD, authMethod: "sasl" };
  expect(saved().servers).toEqual([{ id: ID, name: "Wargames", host: ID, port: irc.port, tls: false, nick, ...login, channels: { "#honk": {} } }]);
  // The text edit keeps the file's formatting, as before.
  expect(readFileSync(path, "utf-8")).toBe(
    `{\n  "servers": [\n    { "id": "${ID}", "name": "Wargames", "host": "${ID}", "port": ${irc.port}, "tls": false, "nick": "${nick}", ` +
      `"username": "${nick}", "password": "${PASSWORD}", "authMethod": "sasl", "channels": { "#honk": {} } }\n  ],\n  "theme": "nord"\n}\n`,
  );
  expect(texts(ID).at(-1)).toBe(`Saved Wargames to ${path}.`);
  expect(texts(ID).join("\n")).not.toContain(PASSWORD);
  expect(modeOf(path).toString(8)).toBe("600");
  expect(m.rememberedServers()).toEqual([]);
  m.disconnectAll();
  await until(() => irc.clientList().length === 0);

  // The next start: the config file alone logs in to the new account.
  const config = loadConfig(["--config", path]);
  const next = new IrcManager({ configPath: path });
  try {
    for (const s of config.servers) next.addServer(s);
    await next.connectServer(ID);
    await until(() => irc.clientList().some((c) => c.account === nick));
  } finally {
    next.disconnectAll();
  }
});

test("/save of a server added with a password writes it, and makes the file 0600 (#413)", async () => {
  m.addServer({ id: "x", host: ID, port: irc.port, tls: false, nick: "goose", password: "hunter2", authMethod: "sasl", autoConnect: false });
  m.runCommandOn("x", "/save");
  await settle();
  expect(saved().servers).toEqual([{ id: "x", host: ID, port: irc.port, tls: false, nick: "goose", password: "hunter2", authMethod: "sasl" }]);
  expect(texts("x").at(-1)).toBe(`Saved ${ID} to ${path}.`);
  expect(modeOf(path).toString(8)).toBe("600");
});

test("/save after /register on a server from the config updates its entry in place (#413)", async () => {
  irc.accountRegistration = "";
  const text = `{\n  "theme": "nord",\n  "servers": [\n    {\n      "id": "lab",\n      "host": "127.0.0.1",\n      "port": ${irc.port},\n      "tls": false,\n      "nick": "goose"\n    }\n  ]\n}\n`;
  writeFileSync(path, text);
  for (const s of loadConfig(["--config", path]).servers) m.addServer(s);
  await m.connectServer("lab");
  await until(() => server("lab")?.status === "connected");
  m.setActive("lab", STATUS_BUFFER);
  m.runCommandOn("lab", `/register * ${PASSWORD}`);
  await until(() => texts("lab").includes("Type /save to log in at every start."));

  m.runCommandOn("lab", "/save");
  await settle();
  // Only the login is new: the rest of the hand-written entry stays byte for byte.
  expect(readFileSync(path, "utf-8")).toBe(
    text.replace('"nick": "goose"', `"nick": "goose",\n      "username": "goose",\n      "password": "${PASSWORD}"`),
  );
  expect(texts("lab").at(-1)).toBe(`Updated Wargames in ${path}.`);
  expect(texts("lab").join("\n")).not.toContain(PASSWORD);
  expect(modeOf(path).toString(8)).toBe("600");

  m.runCommandOn("lab", "/save");
  await settle();
  expect(texts("lab").at(-1)).toBe(`Wargames in ${path} is already up to date.`);
});

test("/save never writes a password to a server with passwordCommand, also after /register (#429)", async () => {
  // NickServ: honk is not logged in yet, so the server takes REGISTER.
  irc.accountRegistration = "";
  const text = `{\n  "servers": [\n    { "id": "lab", "host": "127.0.0.1", "port": ${irc.port}, "tls": false, "nick": "goose", "authMethod": "NickServ", "passwordCommand": ["printf", "pw"] }\n  ]\n}\n`;
  writeFileSync(path, text);
  for (const s of loadConfig(["--config", path]).servers) m.addServer(s);
  await until(() => server("lab")?.status === "connected");
  m.setActive("lab", STATUS_BUFFER);
  m.runCommandOn("lab", `/register * ${PASSWORD}`);
  await until(() => texts("lab").includes("Type /save to log in at every start."));

  m.runCommandOn("lab", "/save");
  await settle();
  // The new account's name and method, so the next start logs in to it with SASL. Not its password.
  const saved = text.replace('"authMethod": "NickServ", "passwordCommand": ["printf", "pw"] }', '"authMethod": "sasl", "passwordCommand": ["printf", "pw"], "username": "goose" }');
  expect(readFileSync(path, "utf-8")).toBe(saved);
  const note = "honk did not save the password: Wargames reads it with passwordCommand. Store the new password where that command reads it.";
  expect(texts("lab").slice(-2)).toEqual([`Updated Wargames in ${path}.`, note]);
  expect(readFileSync(path, "utf-8")).not.toContain(PASSWORD);
  expect(texts("lab").join("\n")).not.toContain(PASSWORD);
  expect(modeOf(path).toString(8)).toBe("644");
  // honk still logs in with the new password until it quits, so a second /save says the same.
  m.runCommandOn("lab", "/save");
  await settle();
  expect(texts("lab").at(-1)).toBe(note);
});

test("/save does not write back the password honk loaded at start, which the file may have changed since (#413)", async () => {
  const text = (password: string) =>
    `{\n  "servers": [\n    { "id": "lab", "host": "127.0.0.1", "port": ${irc.port}, "tls": false, "nick": "goose", "password": "${password}" }\n  ]\n}\n`;
  writeFileSync(path, text("old-pw"));
  for (const s of loadConfig(["--config", path]).servers) m.addServer({ ...s, autoConnect: false });
  // You change the password in the file while honk runs.
  writeFileSync(path, text("new-pw"));
  m.runCommandOn("lab", "/save");
  await settle();
  expect(readFileSync(path, "utf-8")).toBe(text("new-pw"));
  expect(texts("lab").at(-1)).toBe(`lab in ${path} is already up to date.`);
});

test("/save writes a pin set with /trust in this run to the server's entry (#413)", async () => {
  const secure = await FakeIrcd.start({ network: "Wargames", tls: true });
  try {
    const pin = secure.certFingerprint!;
    const text = `{ "servers": [ { "id": "lab", "host": "127.0.0.1", "port": ${secure.port}, "nick": "goose" } ] }\n`;
    writeFileSync(path, text);
    for (const s of loadConfig(["--config", path]).servers) m.addServer({ ...s, autoConnect: false });
    m.runCommandOn("lab", "/save");
    await settle();
    expect(readFileSync(path, "utf-8")).toBe(text);
    m.runCommandOn("lab", `/trust ${pin}`);
    m.runCommandOn("lab", "/save");
    await settle();
    expect(readFileSync(path, "utf-8")).toBe(text.replace('"nick": "goose"', `"nick": "goose", "tlsFingerprint": "${pin}"`));
    expect(texts("lab").at(-1)).toBe(`Updated lab in ${path}.`);
  } finally {
    await secure.stop();
  }
});

test("/save keeps tlsServerName: in a new entry, and in an entry it updates (#489)", async () => {
  // Never connected: /trust only sets the pin.
  const pin = "6C:BA:6D:CD:E5:AB:D0:54:7F:7A:A8:64:8D:84:76:76:EC:53:1F:4A:C7:0B:76:CE:34:03:05:B8:2D:E5:F2:A2";
  const text = `{ "servers": [ { "id": "lab", "host": "127.0.0.1", "port": 6697, "nick": "goose", "tlsServerName": "irc.fake.test" } ] }\n`;
  writeFileSync(path, text);
  for (const s of loadConfig(["--config", path]).servers) m.addServer({ ...s, autoConnect: false });
  m.runCommandOn("lab", `/trust ${pin}`);
  m.runCommandOn("lab", "/save");
  await settle();
  expect(readFileSync(path, "utf-8")).toBe(text.replace('"irc.fake.test"', `"irc.fake.test", "tlsFingerprint": "${pin}"`));
  // The entry is gone from the file, as after an edit: /save writes the whole server again.
  writeFileSync(path, "{}\n");
  m.runCommandOn("lab", "/save");
  await settle();
  expect(saved().servers).toEqual([expect.objectContaining({ id: "lab", tlsServerName: "irc.fake.test", tlsFingerprint: pin })]);
});

import { expect, test } from "bun:test";
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  addServerToConfigText,
  entryText,
  existingServer,
  loginKeys,
  saveListToConfig,
  savedServer,
  saveServerToConfig,
  setIgnoreInConfigText,
  setKeysInConfigText,
} from "./configServers.ts";
import { tempDir } from "./testTempDir.ts";

const modeOf = (p: string) => (statSync(p).mode & 0o777).toString(8);
const otw = { id: "ircs.overthewire.org", host: "ircs.overthewire.org", nick: "goose" };

test("the entry has tlsServerName only with TLS, as the config allows it only there (#489)", () => {
  const s = { id: "a", name: "127.0.0.1", host: "127.0.0.1", nick: "goose", channels: [] as string[], tlsServerName: "a.example" };
  expect(savedServer({ ...s, port: 6697, tls: true }).tlsServerName).toBe("a.example");
  expect(savedServer({ ...s, port: 6697, tls: false }).tlsServerName).toBeUndefined();
});

test("the entry leaves out what the defaults already say", () => {
  const s = { id: "a", name: "a.example", host: "a.example", nick: "goose", channels: [] as string[] };
  expect(savedServer({ ...s, port: 6697, tls: true })).toEqual({ id: "a", host: "a.example", nick: "goose" });
  expect(savedServer({ ...s, port: 6667, tls: false })).toEqual({ id: "a", host: "a.example", port: 6667, nick: "goose" });
  expect(savedServer({ ...s, port: 7000, tls: true })).toEqual({ id: "a", host: "a.example", port: 7000, nick: "goose" });
  expect(savedServer({ ...s, port: 7000, tls: false })).toEqual({ id: "a", host: "a.example", port: 7000, tls: false, nick: "goose" });
  expect(savedServer({ ...s, port: 6667, tls: true })).toEqual({ id: "a", host: "a.example", port: 6667, tls: true, nick: "goose" });
  expect(savedServer({ ...s, port: 6697, tls: false })).toEqual({ id: "a", host: "a.example", port: 6697, tls: false, nick: "goose" });
  expect(savedServer({ ...s, port: 6697, tls: true, channels: ["#a"] }).channels).toEqual({ "#a": {} });
  // The Network's name, so the sidebar shows it before the server says it again.
  expect(savedServer({ ...s, name: "Anet", port: 6697, tls: true })).toEqual({ id: "a", name: "Anet", host: "a.example", nick: "goose" });
});

test("the entry keeps the login: username, and a password with its authMethod (#413)", () => {
  const s = { id: "a", name: "a.example", host: "a.example", port: 6697, tls: true, nick: "goose", channels: [] as string[] };
  expect(savedServer({ ...s, username: "goose", password: "hunter2", authMethod: "sasl" })).toEqual({
    id: "a",
    host: "a.example",
    nick: "goose",
    username: "goose",
    password: "hunter2",
    authMethod: "sasl",
  });
  // The ignore list from /ignore comes after the login.
  expect(Object.keys(savedServer({ ...s, username: "goose", password: "hunter2", authMethod: "sasl", ignore: ["spambot"] }))).toEqual([
    "id",
    "host",
    "nick",
    "username",
    "password",
    "authMethod",
    "ignore",
  ]);
  // No password: no "password" key, and no authMethod that would ask for one.
  expect(savedServer({ ...s, authMethod: "sasl" })).toEqual({ id: "a", host: "a.example", nick: "goose" });
});

test("the entry is one line of JSON with spaces", () => {
  expect(entryText({ ...otw, channels: { "#wargames": {}, "#b": { key: "k" } } })).toBe(
    '{ "id": "ircs.overthewire.org", "host": "ircs.overthewire.org", "nick": "goose", "channels": { "#wargames": {}, "#b": { "key": "k" } } }',
  );
});

test("an empty or missing file becomes a config with only this server", () => {
  const text = addServerToConfigText("", otw);
  expect(text).toBe(`{\n  "servers": [\n    ${entryText(otw)}\n  ]\n}\n`);
});

test("the entry goes after the last server, indented like it, and the rest of the text stays", () => {
  const before = `{
    "theme": "nord",
    "servers": [
        { "id": "libera", "host": "irc.libera.chat", "nick": "goose", "channels": { "#a]b": {} } }
    ],
    "mouse": false
}
`;
  expect(addServerToConfigText(before, otw)).toBe(`{
    "theme": "nord",
    "servers": [
        { "id": "libera", "host": "irc.libera.chat", "nick": "goose", "channels": { "#a]b": {} } },
        ${entryText(otw)}
    ],
    "mouse": false
}
`);
});

test("a server written over several lines gets the entry after its closing brace", () => {
  const before = `{
  "servers": [
    {
      "id": "libera",
      "host": "irc.libera.chat"
    }
  ]
}`;
  const after = addServerToConfigText(before, otw);
  expect(after).toBe(`{
  "servers": [
    {
      "id": "libera",
      "host": "irc.libera.chat"
    },
    ${entryText(otw)}
  ]
}`);
});

test("an empty servers list, one on a single line, and no servers key at all", () => {
  expect(addServerToConfigText(`{\n  "servers": []\n}\n`, otw)).toBe(`{\n  "servers": [\n    ${entryText(otw)}\n  ]\n}\n`);
  expect(addServerToConfigText(`{ "servers": [{ "id": "x", "host": "x.example" }] }`, otw)).toBe(
    `{ "servers": [{ "id": "x", "host": "x.example" },\n  ${entryText(otw)}\n] }`,
  );
  expect(addServerToConfigText(`{\n  "theme": "nord"\n}\n`, otw)).toBe(
    `{\n  "servers": [\n    ${entryText(otw)}\n  ],\n  "theme": "nord"\n}\n`,
  );
  expect(addServerToConfigText("{}", otw)).toBe(`{\n  "servers": [\n    ${entryText(otw)}\n  ]\n}`);
});

test("a servers key inside another object or a string does not count", () => {
  const before = `{ "logs": { "servers": [] }, "note": "\\"servers\\": [", "servers": [] }`;
  const after = addServerToConfigText(before, otw);
  expect(JSON.parse(after)).toEqual({ logs: { servers: [] }, note: '"servers": [', servers: [otw] });
});

test("a server with the same host and port, or the same id, is already there", () => {
  expect(existingServer([{ id: "otw", host: "IRCS.overthewire.org" }], otw)?.found).toBe("same-host");
  expect(existingServer([{ id: "otw", host: "ircs.overthewire.org", port: 6697 }], otw)?.found).toBe("same-host");
  expect(existingServer([{ id: "otw", host: "ircs.overthewire.org", port: 7000 }], otw)?.found).toBeUndefined();
  expect(existingServer([{ id: "ircs.overthewire.org", host: "other.example" }], otw)?.found).toBe("same-id");
  // An entry without an id gets its name, or else its host, as the loader does.
  expect(existingServer([{ host: "ircs.overthewire.org", port: 6667 }], otw)?.found).toBe("same-id");
  expect(existingServer([{ name: "ircs.overthewire.org", host: "x.example" }], otw)?.found).toBe("same-id");
  expect(existingServer(["x", null], otw)?.found).toBeUndefined();
});

test("a file with CRLF line ends gets CRLF in the lines honk adds", () => {
  const before = `{\r\n  "servers": [\r\n    { "id": "x", "host": "x.example" }\r\n  ]\r\n}\r\n`;
  const after = addServerToConfigText(before, otw);
  expect(after.replace(/\r\n/g, "")).not.toContain("\n");
  expect(JSON.parse(after).servers).toHaveLength(2);
});

test("a file that is not a JSON object, or whose servers is not a list, is never written", () => {
  expect(() => addServerToConfigText("{oops", otw)).toThrow(/^it is not valid JSON: /);
  expect(() => addServerToConfigText("[]", otw)).toThrow("not a JSON object");
  expect(() => addServerToConfigText(`{ "servers": {} }`, otw)).toThrow("not a list");
});

test("saving writes through a symlink, creates a missing file, and reads the file as it is now", () => {
  const dir = tempDir("save-server");
  const real = join(dir, "dotfiles", "honk.json");
  mkdirSync(join(dir, "dotfiles"));
  writeFileSync(real, `{ "theme": "nord" }\n`);
  const link = join(dir, "config.json");
  symlinkSync(real, link);
  expect(saveServerToConfig(link, otw, {}).result).toBe("saved");
  expect(JSON.parse(readFileSync(real, "utf-8"))).toEqual({ servers: [otw], theme: "nord" });
  expect(saveServerToConfig(link, otw, {}).result).toBe("up-to-date");

  // A link whose target is not there yet: the target is created, the link stays.
  const dangling = join(dir, "dangling.json");
  symlinkSync(join(dir, "dotfiles", "later.json"), dangling);
  saveServerToConfig(dangling, otw, {});
  expect(lstatSync(dangling).isSymbolicLink()).toBe(true);
  expect(JSON.parse(readFileSync(join(dir, "dotfiles", "later.json"), "utf-8"))).toEqual({ servers: [otw] });

  const fresh = join(dir, "new.json");
  saveServerToConfig(fresh, otw, {});
  expect(JSON.parse(readFileSync(fresh, "utf-8"))).toEqual({ servers: [otw] });
});

test("a saved password makes the file 0600, also through a symlink; without one the mode stays (#413)", () => {
  const dir = tempDir("save-secret");
  mkdirSync(join(dir, "dotfiles"));
  const real = join(dir, "dotfiles", "honk.json");
  writeFileSync(real, `{ "theme": "nord" }\n`);
  chmodSync(real, 0o644);
  const link = join(dir, "config.json");
  symlinkSync(real, link);

  saveServerToConfig(link, { id: "x", host: "x.example", nick: "goose" }, {});
  expect(modeOf(real)).toBe("644");
  saveServerToConfig(link, { ...otw, password: "hunter2", authMethod: "sasl" }, {});
  expect(modeOf(real)).toBe("600");
  expect(lstatSync(link).isSymbolicLink()).toBe(true);
  expect(readdirSync(join(dir, "dotfiles"))).toEqual(["honk.json"]);
  // A later /ignore rewrites the file and keeps it 0600.
  expect(saveListToConfig(link, otw.id, { ignore: ["spambot"] })).toBe(true);
  expect(modeOf(real)).toBe("600");
  expect(JSON.parse(readFileSync(real, "utf-8")).servers[1]).toMatchObject({ password: "hunter2", ignore: ["spambot"] });
});

test("setIgnoreInConfigText adds the list after the last key, on its own line when each key has one (#361)", () => {
  const oneLine = '{ "servers": [ { "id": "lab", "host": "h" }, { "host": "other" } ] }\n';
  expect(setIgnoreInConfigText(oneLine, "lab", ["spambot"])).toBe(
    '{ "servers": [ { "id": "lab", "host": "h", "ignore": ["spambot"] }, { "host": "other" } ] }\n',
  );
  const lines = `{
  "theme": "nord",
  "servers": [
    {
      "id": "lab",
      "host": "h"
    }
  ]
}
`;
  expect(setIgnoreInConfigText(lines, "lab", ["spambot", "*!*@1.2.3.4 ctcp"])).toBe(`{
  "theme": "nord",
  "servers": [
    {
      "id": "lab",
      "host": "h",
      "ignore": ["spambot", "*!*@1.2.3.4 ctcp"]
    }
  ]
}
`);
  expect(setIgnoreInConfigText(lines.replace(/\n/g, "\r\n"), "lab", ["x"])).toContain('"host": "h",\r\n      "ignore": ["x"]\r\n');
});

test("setIgnoreInConfigText replaces a list that is there, finds the server by its id, name or host, and leaves others alone", () => {
  const text = '{"servers": [{"host": "a.net", "ignore": ["old"]}, {"name": "B", "host": "b.net", "note": "ignore \\"x\\" ]"}]}';
  expect(setIgnoreInConfigText(text, "a.net", [])).toBe('{"servers": [{"host": "a.net", "ignore": []}, {"name": "B", "host": "b.net", "note": "ignore \\"x\\" ]"}]}');
  expect(setIgnoreInConfigText(text, "B", ["eve"])).toBe(
    '{"servers": [{"host": "a.net", "ignore": ["old"]}, {"name": "B", "host": "b.net", "note": "ignore \\"x\\" ]", "ignore": ["eve"]}]}',
  );
  expect(setIgnoreInConfigText(text, "c.net", ["eve"])).toBeUndefined();
  expect(setIgnoreInConfigText("{}", "a.net", ["eve"])).toBeUndefined();
  expect(() => setIgnoreInConfigText("{ nope", "a.net", [])).toThrow("not valid JSON");
});

test("saveListToConfig writes the file, and says false for a server it does not have", () => {
  const path = join(tempDir("ignore-config"), "config.json");
  expect(saveListToConfig(path, "lab", { ignore: ["bob"] })).toBe(false);
  writeFileSync(path, '{ "servers": [ { "id": "lab", "host": "h" } ] }\n');
  expect(saveListToConfig(path, "lab", { ignore: ["bob"] })).toBe(true);
  expect(readFileSync(path, "utf-8")).toBe('{ "servers": [ { "id": "lab", "host": "h", "ignore": ["bob"] } ] }\n');
  expect(saveListToConfig(path, "lab", { bridges: ["d"] })).toBe(true);
  expect(readFileSync(path, "utf-8")).toBe('{ "servers": [ { "id": "lab", "host": "h", "ignore": ["bob"], "bridges": ["d"] } ] }\n');
  expect(saveListToConfig(path, "other", { ignore: ["bob"] })).toBe(false);
});

const PIN = "6C:BA:6D:CD:E5:AB:D0:54:7F:7A:A8:64:8D:84:76:76:EC:53:1F:4A:C7:0B:76:CE:34:03:05:B8:2D:E5:F2:A2";

test("setKeysInConfigText replaces the keys that are there, adds the others, and keeps every other byte", () => {
  // Hand-written: aligned values, a blank line, two keys on one line, no trailing newline.
  const text = `{
  "servers": [
    {
      "id":       "lab",
      "host":     "lab.example",   "nick": "goose",
      "password": "old"
    },

    { "id": "other", "host": "other.example" }
  ]
}`;
  const isLab = (s: Record<string, unknown>) => s.id === "lab";
  expect(setKeysInConfigText(text, isLab, { password: "new", username: "goose", authMethod: "sasl" })).toBe(`{
  "servers": [
    {
      "id":       "lab",
      "host":     "lab.example",   "nick": "goose",
      "password": "new",
      "username": "goose",
      "authMethod": "sasl"
    },

    { "id": "other", "host": "other.example" }
  ]
}`);
  // The same values: the text comes back as it was.
  expect(setKeysInConfigText(text, isLab, { password: "old", nick: "goose" })).toBe(text);
  expect(setKeysInConfigText(text, (s) => s.id === "none", { password: "x" })).toBeUndefined();
  expect(setKeysInConfigText('{ "servers": [ {} ] }', () => true, { a: 1, b: ["x"] })).toBe('{ "servers": [ { "a": 1, "b": ["x"] } ] }');
});

test("loginKeys takes only the login and the pin a command changed, and leaves out what the file already says (#413)", () => {
  const entry = savedServer({ ...otw, nick: "goose_", name: otw.host, port: 6697, tls: true, channels: ["#a"], username: "goose", password: "pw", authMethod: "sasl", tlsFingerprint: PIN });
  // Not the running nick, which may be a fallback, nor the channels.
  const both = { login: true, pin: true };
  expect(loginKeys({ host: otw.host, nick: "goose" }, entry, both)).toEqual({ username: "goose", password: "pw", tlsFingerprint: PIN });
  // Only what a command changed in this run: the login honk loaded at start may be old.
  expect(loginKeys({ host: otw.host, password: "newer" }, entry, {})).toEqual({});
  expect(loginKeys({ host: otw.host, password: "newer" }, entry, { pin: true })).toEqual({ tlsFingerprint: PIN });
  expect(loginKeys({ host: otw.host }, entry, { login: true })).toEqual({ username: "goose", password: "pw" });
  expect(loginKeys({ host: otw.host, authMethod: "nickserv", tlsFingerprint: PIN.replace(/:/g, "").toLowerCase() }, entry, both)).toEqual({
    username: "goose",
    password: "pw",
    authMethod: "sasl",
  });
  // Nothing known: nothing to write, and the file keeps its own keys.
  expect(loginKeys({ host: otw.host, password: "mine" }, savedServer({ ...otw, name: otw.host, port: 6697, tls: true, channels: [] }), both)).toEqual({});
});

test("/save never writes a password next to a passwordCommand in the file, even one added after honk started (#429)", () => {
  const path = join(tempDir("update-config"), "config.json");
  const text = `{ "servers": [ { "id": "otw", "host": "ircs.overthewire.org", "nick": "goose", "passwordCommand": ["pass", "show", "otw"] } ] }\n`;
  writeFileSync(path, text);
  chmodSync(path, 0o644);
  // /register made the account goose2: its name is saved, its password is not.
  const entry = savedServer({ ...otw, name: otw.host, port: 6697, tls: true, channels: [], username: "goose2", password: "new", authMethod: "sasl", tlsFingerprint: PIN });
  expect(saveServerToConfig(path, entry, { login: true })).toEqual({ result: "updated", passwordLeftOut: true });
  const withName = text.replace('"otw"] }', '"otw"], "username": "goose2" }');
  expect(readFileSync(path, "utf-8")).toBe(withName);
  // No secret in the file: it keeps its mode.
  expect(modeOf(path)).toBe("644");
  expect(saveServerToConfig(path, entry, { login: true })).toEqual({ result: "up-to-date", passwordLeftOut: true });
  // The pin is no secret: it is still written.
  expect(saveServerToConfig(path, entry, { login: true, pin: true })).toEqual({ result: "updated", passwordLeftOut: true });
  expect(readFileSync(path, "utf-8")).toBe(withName.replace('"goose2" }', `"goose2", "tlsFingerprint": "${PIN}" }`));
  expect(modeOf(path)).toBe("644");
  // Without a /register in this run there is nothing to leave out.
  expect(saveServerToConfig(path, entry, {})).toEqual({ result: "up-to-date" });
});

test("/save on a server the file has updates its login in place, writes 0600, and nothing when up to date (#413)", () => {
  const path = join(tempDir("update-config"), "config.json");
  const text = `{
  "theme": "nord",
  "servers": [
    { "id": "otw", "name": "OverTheWire", "host": "ircs.overthewire.org", "nick": "goose", "password": "old", "channels": { "#wargames": {} } }
  ]
}
`;
  writeFileSync(path, text);
  chmodSync(path, 0o644);
  const entry = savedServer({ ...otw, nick: "goose_", name: "OverTheWire", port: 6697, tls: true, channels: [], username: "goose", password: "new", authMethod: "sasl" });
  // Without a /register in this run, the file's password stays: it may be newer.
  expect(saveServerToConfig(path, entry, {}).result).toBe("up-to-date");
  expect(readFileSync(path, "utf-8")).toBe(text);
  expect(saveServerToConfig(path, entry, { login: true }).result).toBe("updated");
  // Only the login changed: the nick, the channels and the layout stay as written.
  expect(readFileSync(path, "utf-8")).toBe(text.replace('"password": "old"', '"password": "new"').replace('{ "#wargames": {} }', '{ "#wargames": {} }, "username": "goose"'));
  expect(modeOf(path)).toBe("600");

  chmodSync(path, 0o644);
  const mtime = statSync(path).mtimeMs;
  expect(saveServerToConfig(path, entry, { login: true }).result).toBe("up-to-date");
  expect(statSync(path).mtimeMs).toBe(mtime);
  expect(modeOf(path)).toBe("644");
  // Two entries with the same host and port: the one with this server's id gets the login.
  const two = `{ "servers": [ { "id": "a", "host": "h.example" }, { "id": "b", "host": "h.example" } ] }\n`;
  writeFileSync(path, two);
  expect(saveServerToConfig(path, { id: "b", host: "h.example", nick: "bob", password: "pw" }, { login: true }).result).toBe("updated");
  expect(readFileSync(path, "utf-8")).toBe(two.replace('{ "id": "b", "host": "h.example" }', '{ "id": "b", "host": "h.example", "password": "pw" }'));
  // With none of this id, honk can't tell which account it is, and writes nothing.
  expect(saveServerToConfig(path, { id: "c", host: "h.example", nick: "carol", password: "pw" }, { login: true }).result).toBe("several");
  writeFileSync(path, text);
  // Another server with the same id is still not touched.
  expect(saveServerToConfig(path, { ...entry, id: "otw", host: "other.example" }, {}).result).toBe("same-id");
});

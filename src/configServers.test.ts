import { expect, test } from "bun:test";
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addServerToConfigText, entryText, existingServer, savedServer, saveServerToConfig } from "./configServers.ts";
import { tempDir } from "./testTempDir.ts";

const otw = { id: "ircs.overthewire.org", host: "ircs.overthewire.org", nick: "goose" };

test("the entry leaves out what the defaults already say", () => {
  const s = { id: "a", name: "a.example", host: "a.example", nick: "goose", channels: [] as string[] };
  expect(savedServer({ ...s, port: 6697, tls: true })).toEqual({ id: "a", host: "a.example", nick: "goose" });
  expect(savedServer({ ...s, port: 6667, tls: false })).toEqual({ id: "a", host: "a.example", port: 6667, nick: "goose" });
  expect(savedServer({ ...s, port: 7000, tls: true })).toEqual({ id: "a", host: "a.example", port: 7000, nick: "goose" });
  expect(savedServer({ ...s, port: 7000, tls: false })).toEqual({ id: "a", host: "a.example", port: 7000, tls: false, nick: "goose" });
  expect(savedServer({ ...s, port: 6667, tls: true })).toEqual({ id: "a", host: "a.example", port: 6667, tls: true, nick: "goose" });
  expect(savedServer({ ...s, port: 6697, tls: false })).toEqual({ id: "a", host: "a.example", port: 6697, tls: false, nick: "goose" });
  expect(savedServer({ ...s, port: 6697, tls: true, channels: ["#a"] }).channels).toEqual(["#a"]);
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
  // No password: no "password" key, and no authMethod that would ask for one.
  expect(savedServer({ ...s, authMethod: "sasl" })).toEqual({ id: "a", host: "a.example", nick: "goose" });
});

test("the entry is one line of JSON with spaces", () => {
  expect(entryText({ ...otw, channels: ["#wargames", "#b"] })).toBe(
    '{ "id": "ircs.overthewire.org", "host": "ircs.overthewire.org", "nick": "goose", "channels": ["#wargames", "#b"] }',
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
        { "id": "libera", "host": "irc.libera.chat", "nick": "goose", "channels": ["#a]b"] }
    ],
    "mouse": false
}
`;
  expect(addServerToConfigText(before, otw)).toBe(`{
    "theme": "nord",
    "servers": [
        { "id": "libera", "host": "irc.libera.chat", "nick": "goose", "channels": ["#a]b"] },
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
  expect(existingServer([{ id: "otw", host: "IRCS.overthewire.org" }], otw)).toBe("same-host");
  expect(existingServer([{ id: "otw", host: "ircs.overthewire.org", port: 6697 }], otw)).toBe("same-host");
  expect(existingServer([{ id: "otw", host: "ircs.overthewire.org", port: 7000 }], otw)).toBeUndefined();
  expect(existingServer([{ id: "ircs.overthewire.org", host: "other.example" }], otw)).toBe("same-id");
  // An entry without an id gets its name, or else its host, as the loader does.
  expect(existingServer([{ host: "ircs.overthewire.org", port: 6667 }], otw)).toBe("same-id");
  expect(existingServer([{ name: "ircs.overthewire.org", host: "x.example" }], otw)).toBe("same-id");
  expect(existingServer(["x", null], otw)).toBeUndefined();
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
  expect(saveServerToConfig(link, otw)).toBe("saved");
  expect(JSON.parse(readFileSync(real, "utf-8"))).toEqual({ servers: [otw], theme: "nord" });
  expect(saveServerToConfig(link, otw)).toBe("same-host");

  // A link whose target is not there yet: the target is created, the link stays.
  const dangling = join(dir, "dangling.json");
  symlinkSync(join(dir, "dotfiles", "later.json"), dangling);
  saveServerToConfig(dangling, otw);
  expect(lstatSync(dangling).isSymbolicLink()).toBe(true);
  expect(JSON.parse(readFileSync(join(dir, "dotfiles", "later.json"), "utf-8"))).toEqual({ servers: [otw] });

  const fresh = join(dir, "new.json");
  saveServerToConfig(fresh, otw);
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
  const modeOf = (p: string) => (statSync(p).mode & 0o777).toString(8);

  saveServerToConfig(link, { id: "x", host: "x.example", nick: "goose" });
  expect(modeOf(real)).toBe("644");
  saveServerToConfig(link, { ...otw, password: "hunter2", authMethod: "sasl" });
  expect(modeOf(real)).toBe("600");
  expect(lstatSync(link).isSymbolicLink()).toBe(true);
  expect(readdirSync(join(dir, "dotfiles"))).toEqual(["honk.json"]);
});

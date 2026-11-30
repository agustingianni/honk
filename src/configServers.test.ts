import { expect, test } from "bun:test";
import { lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addServerToConfigText, entryText, savedServer, saveServerToConfig } from "./configServers.ts";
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
  const after = addServerToConfigText(before, otw) as string;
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
  const after = addServerToConfigText(before, otw) as string;
  expect(JSON.parse(after)).toEqual({ logs: { servers: [] }, note: '"servers": [', servers: [otw] });
});

test("a server with the same host and port, or the same id, is already there", () => {
  const text = (servers: object[]) => JSON.stringify({ servers });
  expect(addServerToConfigText(text([{ id: "otw", host: "IRCS.overthewire.org" }]), otw)).toBe("same-host");
  expect(addServerToConfigText(text([{ id: "otw", host: "ircs.overthewire.org", port: 6697 }]), otw)).toBe("same-host");
  expect(addServerToConfigText(text([{ id: "otw", host: "ircs.overthewire.org", port: 7000 }]), otw)).toStartWith("{");
  expect(addServerToConfigText(text([{ id: "ircs.overthewire.org", host: "other.example" }]), otw)).toBe("same-id");
  // An entry without an id gets its name, or else its host, as the loader does.
  expect(addServerToConfigText(text([{ host: "ircs.overthewire.org", port: 6667 }]), otw)).toBe("same-id");
  expect(addServerToConfigText(text([{ name: "ircs.overthewire.org", host: "x.example" }]), otw)).toBe("same-id");
});

test("a file with CRLF line ends gets CRLF in the lines honk adds", () => {
  const before = `{\r\n  "servers": [\r\n    { "id": "x", "host": "x.example" }\r\n  ]\r\n}\r\n`;
  const after = addServerToConfigText(before, otw) as string;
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
  expect(saveServerToConfig(link, otw)).toEqual({ kind: "saved", path: link, text: entryText(otw) });
  expect(JSON.parse(readFileSync(real, "utf-8"))).toEqual({ servers: [otw], theme: "nord" });
  expect(saveServerToConfig(link, otw)).toEqual({ kind: "same-host", path: link });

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

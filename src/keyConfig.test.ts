import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ConfigError, loadConfig } from "./config.ts";
import { IrcManager } from "./irc/manager.ts";
import { readKeys } from "./keyConfig.ts";
import { applyBindings, keyName, type KeyPress, matches, resolveBindings } from "./keys.ts";
import { tempDir } from "./testTempDir.ts";

afterEach(() => applyBindings());

const press = (name: string, mods: Partial<KeyPress> = {}): KeyPress => ({ name, ctrl: false, meta: false, shift: false, ...mods });

/** The error readKeys gives for `keys`, without the file name. */
function refusal(keys: unknown): string {
  try {
    readKeys("honk.json", keys);
  } catch (err) {
    expect(err).toBeInstanceOf(ConfigError);
    return (err as Error).message.replace("honk.json: ", "");
  }
  throw new Error("readKeys took it");
}

test("a list, one string, a comma list, none and false", () => {
  expect(readKeys("honk.json", undefined)).toEqual({});
  expect(readKeys("honk.json", { nextBuffer: ["alt+down", "Ctrl+G"] })).toEqual({ nextBuffer: ["alt+down", "ctrl+g"] });
  expect(readKeys("honk.json", { nextBuffer: "alt+down, ctrl+g" })).toEqual({ nextBuffer: ["alt+down", "ctrl+g"] });
  expect(readKeys("honk.json", { closeBuffer: "none", search: false, preview: [] })).toEqual({ closeBuffer: [], search: [], preview: [] });
  // A comma right after "+" is the comma key.
  expect(readKeys("honk.json", { nextBuffer: "alt+,,alt+." })).toEqual({ nextBuffer: ["alt+,", "alt+."] });
});

test("the names @opentui/keymap reads: option, meta, control, enter, plus", () => {
  applyBindings(resolveBindings(readKeys("honk.json", { closeBuffer: "option+x", nextBuffer: "meta+enter", search: "control+t", preview: "alt+plus" })));
  expect(matches(press("x", { option: true }), "closeBuffer")).toBe(true);
  expect(matches(press("return", { meta: true }), "nextBuffer")).toBe(true);
  expect(matches(press("t", { ctrl: true }), "search")).toBe(true);
  expect(matches(press("+", { meta: true }), "preview")).toBe(true);
});

test("each refusal says what is wrong", () => {
  expect(refusal([])).toBe('"keys" must be an object, such as {"closeBuffer": ["ctrl+x"]}');
  expect(refusal({ closeBufer: [] })).toBe('"keys.closeBufer" is not an action. Did you mean "closeBuffer"? See "Keys" in the README');
  expect(refusal({ closeBuffer: [1] })).toBe('"keys.closeBuffer" must be a list of keys, such as ["ctrl+x"], or "none" for no key');
  expect(refusal({ closeBuffer: "hyper+w" })).toContain("can't see Super, Cmd or Hyper yet");
  expect(refusal({ closeBuffer: "alt+wat" })).toBe('"keys.closeBuffer" has "alt+wat", which is not a key');
  expect(refusal({ closeBuffer: "alt+alt+w" })).toContain("which is not a key. Write keys such as");
  expect(refusal({ closeBuffer: "w" })).toBe('"keys.closeBuffer" has "w", which types a character: add ctrl or alt');
  expect(refusal({ closeBuffer: "ctrl+1" })).toContain("can't send Ctrl with a digit or a symbol");
  expect(refusal({ closeBuffer: "alt+shift+w" })).toContain("send Shift with a letter as the letter alone");
  expect(refusal({ closeBuffer: "alt+shift+1" })).toContain('write the character it types, such as "alt+!"');
  expect(refusal({ closeBuffer: "ctrl+w" })).toBe('"keys.closeBuffer" has "ctrl+w", which deletes a word in the input');
  expect(refusal({ closeBuffer: "ctrl+h" })).toContain("is Backspace in most terminals");
  expect(refusal({ closeBuffer: "ctrl+x", nextBuffer: "ctrl+x" })).toBe('"keys.nextBuffer" has "ctrl+x", which "keys.closeBuffer" has too');
});

test("two actions that never work at the same time may share a user key", () => {
  // Ctrl+T in the channel list, and in the chat.
  expect(readKeys("honk.json", { reloadChannels: "ctrl+t", closeBuffer: "ctrl+t" })).toEqual({ reloadChannels: ["ctrl+t"], closeBuffer: ["ctrl+t"] });
});

test("a user key is taken from another action's default keys", () => {
  applyBindings(resolveBindings({ closeBuffer: ["alt+l"] }));
  expect(matches(press("l", { meta: true }), "closeBuffer")).toBe(true);
  expect(matches(press("l", { meta: true }), "listChannels")).toBe(false);
  expect(keyName("listChannels")).toBeUndefined();
  // Other actions keep their keys.
  expect(keyName("toggleUserList")).toBe("Alt+U");
});

test("the config file's keys reach loadConfig", () => {
  const path = join(tempDir("keys"), "config.json");
  writeFileSync(path, JSON.stringify({ keys: { closeBuffer: "ctrl+x" } }));
  expect(loadConfig(["--config", path]).keys).toEqual({ closeBuffer: ["ctrl+x"] });
  writeFileSync(path, JSON.stringify({ keys: { closeBuffer: "ctrl+w" } }));
  expect(() => loadConfig(["--config", path])).toThrow('"keys.closeBuffer" has "ctrl+w", which deletes a word in the input');
});

test("/reload reads the keys again, and keeps them when the file is wrong", () => {
  const path = join(tempDir("keys"), "config.json");
  writeFileSync(path, JSON.stringify({ servers: [] }));
  const m = new IrcManager({ configPath: path });

  writeFileSync(path, JSON.stringify({ servers: [], keys: { closeBuffer: "ctrl+x" } }));
  expect(m.reloadConfig()[0]?.text).toBe(`Reloaded ${path}: changed the keys.`);
  expect(keyName("closeBuffer")).toBe("Ctrl+X");

  writeFileSync(path, JSON.stringify({ servers: [], keys: { closeBuffer: "ctrl+w" } }));
  expect(m.reloadConfig()[0]?.text).toContain("Nothing changed.");
  expect(keyName("closeBuffer")).toBe("Ctrl+X");

  writeFileSync(path, JSON.stringify({ servers: [] }));
  expect(m.reloadConfig()[0]?.text).toBe(`Reloaded ${path}: changed the keys.`);
  expect(keyName("closeBuffer")).toBe("Alt+W");
});

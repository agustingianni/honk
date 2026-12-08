import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseKeypress } from "@opentui/core";
import { startClientSettings } from "./clientSettings.ts";
import { loadConfig } from "./config.ts";
import { ConfigError } from "./configValues.ts";
import { IrcManager } from "./irc/manager.ts";
import { readKeys } from "./keyConfig.ts";
import { applyBindings, keyName, type KeyPress, leaderKeyName, matches, resolveBindings } from "./keys.ts";
import { testSettings } from "./testApp.tsx";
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
  // After "++", the plus key, a comma separates keys again.
  expect(readKeys("honk.json", { nextBuffer: "alt++,alt+x" })).toEqual({ nextBuffer: ["alt++", "alt+x"] });
});

test("the names @opentui/keymap reads: option, meta, control, pgup, plus", () => {
  applyBindings(resolveBindings(readKeys("honk.json", { closeBuffer: "option+x", nextBuffer: "meta+pgup", search: "control+t", preview: "alt+plus" })));
  expect(matches(press("x", { option: true }), "closeBuffer")).toBe(true);
  expect(matches(press("pageup", { meta: true }), "nextBuffer")).toBe(true);
  expect(matches(press("t", { ctrl: true }), "search")).toBe(true);
  expect(matches(press("+", { meta: true }), "preview")).toBe(true);
});

test("each refusal says what is wrong", () => {
  expect(refusal([])).toBe('"keys" must be an object, such as {"closeBuffer": ["ctrl+g"]}');
  expect(refusal({ closeBufer: [] })).toBe('"keys.closeBufer" is not an action. Did you mean "closeBuffer"? See https://agustingianni.github.io/honk/docs/using/keys/#change-the-keys');
  expect(refusal({ closeBuffer: [1] })).toBe('"keys.closeBuffer" must be a list of keys, such as ["ctrl+g"], or "none" for no key');
  expect(refusal({ closeBuffer: "hyper+w" })).toBe('"keys.closeBuffer" has "hyper+w", which honk does not take yet: Super, Cmd and Hyper reach honk only in a terminal with the kitty keyboard protocol');
  expect(refusal({ closeBuffer: "alt+wat" })).toBe('"keys.closeBuffer" has "alt+wat", which is not a key. Write keys such as "alt+w" or "ctrl+shift+up"');
  expect(refusal({ closeBuffer: "alt+alt+w" })).toContain("which is not a key. Write keys such as");
  expect(refusal({ closeBuffer: "w" })).toBe('"keys.closeBuffer" has "w", which types a character: add ctrl or alt, or start it with <leader>');
  expect(refusal({ closeBuffer: "ctrl+1" })).toContain("can't send Ctrl with a digit or a symbol");
  expect(refusal({ closeBuffer: "ctrl+shift+w" })).toContain("send Ctrl+Shift with a letter as Ctrl alone");
  expect(refusal({ closeBuffer: "ctrl+tab" })).toBe('"keys.closeBuffer" has "ctrl+tab", which most terminals send as plain Tab');
  expect(refusal({ closeBuffer: "shift+enter" })).toContain("send as plain Enter");
  expect(refusal({ closeBuffer: "shift+tab" })).toContain("steps back in the completion list");
  expect(refusal({ closeBuffer: "alt+constructor" })).toContain("is not a key");
  expect(refusal({ closeBuffer: "tostring+w" })).toContain("is not a key");
  expect(refusal({ pin1: "ctrl+o" })).toBe('"keys.pin1" has "ctrl+o", which opens the omnibox. Give "keys.omnibox" another key too');
  expect(refusal({ omnibox: "ctrl+k" })).toBe('"keys.omnibox" has "ctrl+k", which deletes to the end of the input');
  expect(refusal({ closeBuffer: "alt+shift+1" })).toContain('write the character it types, such as "alt+!"');
  expect(refusal({ closeBuffer: "ctrl+w" })).toBe('"keys.closeBuffer" has "ctrl+w", which deletes a word in the input');
  expect(refusal({ closeBuffer: "ctrl+y" })).toBe('"keys.closeBuffer" has "ctrl+y", which pastes the text deleted last in the input');
  expect(refusal({ closeBuffer: "ctrl+h" })).toContain("is Backspace in most terminals");
  expect(refusal({ closeBuffer: "ctrl+g", nextBuffer: "ctrl+g" })).toBe('"keys.nextBuffer" has "ctrl+g", which "keys.closeBuffer" has too');
});

test("the leader key can change, and keys after it may be plain keys", () => {
  expect(readKeys("honk.json", { leader: "ctrl+g", closeBuffer: ["alt+w", "<leader>q"] })).toEqual({
    leader: ["ctrl+g"],
    closeBuffer: ["alt+w", "<leader>q"],
  });
  applyBindings(resolveBindings({ leader: ["ctrl+g"] }));
  expect(matches(press("g", { ctrl: true }), "leader")).toBe(true);
  expect(leaderKeyName("closeBuffer")).toBe("Ctrl+G W");
  expect(refusal({ leader: "<leader>x" })).toBe('"keys.leader" has "<leader>x": the leader key is one key, such as "ctrl+x", with no <leader> before it');
  expect(refusal({ pin1: "<leader>q", closeBuffer: "<leader>q" })).toBe('"keys.closeBuffer" has "<leader>q", which "keys.pin1" has too');
  // Keys honk or the terminal acts on first, or that arrive as another key.
  expect(refusal({ closeBuffer: "<leader>ctrl+c" })).toBe('"keys.closeBuffer" has "<leader>ctrl+c", which clears the input, quits on a second press, closes the omnibox or image preview, or copies the selection');
  expect(refusal({ closeBuffer: "<leader>ctrl+i" })).toBe('"keys.closeBuffer" has "<leader>ctrl+i", which is Tab in most terminals');
  expect(refusal({ reloadChannels: "<leader>r" })).toBe(
    '"keys.reloadChannels" has "<leader>r", which can\'t work: the leader key works only in the chat view, not in the channel list',
  );
  // A key after the leader is taken from another action's defaults, like any key.
  applyBindings(resolveBindings({ pin1: ["<leader>w"] }));
  expect(keyName("closeBuffer")).toBe("Alt+W");
  expect(leaderKeyName("closeBuffer")).toBeUndefined();
});

test("the omnibox's key can move when the config gives the omnibox another one", () => {
  expect(readKeys("honk.json", { pin1: "ctrl+o", omnibox: "alt+o" })).toEqual({ pin1: ["ctrl+o"], omnibox: ["alt+o"] });
});

test("Alt+Shift+W reaches honk as \"W\" with Shift, and is \"alt+shift+w\"", () => {
  applyBindings(resolveBindings(readKeys("honk.json", { closeBuffer: "alt+shift+w" })));
  const key = parseKeypress("\x1bW")!;
  expect(matches(key, "closeBuffer")).toBe(true);
});

test("two actions that never work at the same time may share a user key", () => {
  // Ctrl+T in the channel list, and in the chat.
  expect(readKeys("honk.json", { reloadChannels: "ctrl+t", closeBuffer: "ctrl+t" })).toEqual({ reloadChannels: ["ctrl+t"], closeBuffer: ["ctrl+t"] });
});

test("a user key is taken from another action's default keys", () => {
  applyBindings(resolveBindings({ closeBuffer: ["alt+l"] }));
  expect(matches(press("l", { meta: true }), "closeBuffer")).toBe(true);
  expect(matches(press("l", { meta: true }), "listChannels")).toBe(false);
  // Only its key after the leader is left.
  expect(keyName("listChannels")).toBe("Ctrl+X L");
  // Other actions keep their keys.
  expect(keyName("toggleUserList")).toBe("Alt+U");
});

test("the config file's keys reach the client, which checks them", () => {
  const path = join(tempDir("keys"), "config.json");
  writeFileSync(path, JSON.stringify({ keys: { closeBuffer: "ctrl+g" } }));
  expect(startClientSettings(loadConfig(["--config", path]), {}).keys).toEqual({ closeBuffer: ["ctrl+g"] });
  // The Core passes them on as the file has them.
  writeFileSync(path, JSON.stringify({ keys: { closeBuffer: "ctrl+w" } }));
  const config = loadConfig(["--config", path]);
  expect(config.keys).toEqual({ closeBuffer: "ctrl+w" });
  expect(() => startClientSettings(config, {})).toThrow('"keys.closeBuffer" has "ctrl+w", which deletes a word in the input');
});

test("/reload reads the keys again, and keeps them when the file is wrong", () => {
  const path = join(tempDir("keys"), "config.json");
  writeFileSync(path, JSON.stringify({ servers: [] }));
  // As index.tsx does it: each draw puts the keys in use.
  const settings = testSettings(new IrcManager({ configPath: path }), path, { onUse: (next) => applyBindings(resolveBindings(next.keys)) });

  writeFileSync(path, JSON.stringify({ servers: [], keys: { closeBuffer: "ctrl+g" } }));
  expect(settings.reload()[0]?.text).toBe(`Reloaded ${path}: changed the keys.`);
  expect(keyName("closeBuffer")).toBe("Ctrl+G");

  writeFileSync(path, JSON.stringify({ servers: [], keys: { closeBuffer: "ctrl+w" } }));
  expect(settings.reload()[0]?.text).toContain("Nothing changed.");
  expect(keyName("closeBuffer")).toBe("Ctrl+G");

  writeFileSync(path, JSON.stringify({ servers: [] }));
  expect(settings.reload()[0]?.text).toBe(`Reloaded ${path}: changed the keys.`);
  expect(keyName("closeBuffer")).toBe("Alt+W");
});

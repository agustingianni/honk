import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config.ts";
import { readSettingsFile, saveSettingInFile, setSettingInText } from "./settingsFile.ts";
import { tempDir } from "./testTempDir.ts";

describe("setSettingInText", () => {
  test("replaces a value and keeps the rest of the text", () => {
    const text = '{\n  "theme": "nord",\n  "servers": [ { "host": "irc.libera.chat" } ]\n}\n';
    expect(setSettingInText(text, "theme", "dracula")).toBe('{\n  "theme": "dracula",\n  "servers": [ { "host": "irc.libera.chat" } ]\n}\n');
    expect(setSettingInText('{ "highlights": ["a"] }', "highlights", ["honk", "deploy failed"])).toBe('{ "highlights": ["honk", "deploy failed"] }');
  });

  test("adds a key first, with the indent of the key after it", () => {
    expect(setSettingInText('{\n    "notifications": false,\n    "servers": []\n}\n', "bell", true)).toBe(
      '{\n    "bell": true,\n    "notifications": false,\n    "servers": []\n}\n',
    );
    // Keys on one line: the new one joins them.
    expect(setSettingInText('{ "servers": [] }\n', "theme", "nord")).toBe('{ "theme": "nord", "servers": [] }\n');
  });

  test("keeps Windows line endings", () => {
    expect(setSettingInText('{\r\n  "servers": []\r\n}\r\n', "bell", true)).toBe('{\r\n  "bell": true,\r\n  "servers": []\r\n}\r\n');
  });

  test("fills an empty object", () => {
    expect(setSettingInText("{}\n", "theme", "nord")).toBe('{ "theme": "nord" }\n');
    expect(setSettingInText("{ }", "theme", "nord")).toBe('{ "theme": "nord" }');
  });

  test("a key with the same name inside a server is not the setting", () => {
    expect(setSettingInText('{ "servers": [ { "theme": "x" } ] }', "theme", "nord")).toBe('{ "theme": "nord", "servers": [ { "theme": "x" } ] }');
  });

  test("takes a key out, with its comma, wherever it is", () => {
    const text = '{\n  "bell": true,\n  "joinPart": "smart",\n  "servers": []\n}\n';
    expect(setSettingInText(text, "bell", undefined)).toBe('{\n  "joinPart": "smart",\n  "servers": []\n}\n');
    expect(setSettingInText(text, "joinPart", undefined)).toBe('{\n  "bell": true,\n  "servers": []\n}\n');
    expect(setSettingInText('{\n  "servers": [],\n  "bell": true\n}\n', "bell", undefined)).toBe('{\n  "servers": []\n}\n');
    expect(setSettingInText('{ "bell": true }\n', "bell", undefined)).toBe("{}\n");
    expect(setSettingInText('{ "servers": [] }', "bell", undefined)).toBe('{ "servers": [] }');
  });

  test("refuses a key that is in the file twice: JSON.parse keeps the last one", () => {
    expect(() => setSettingInText('{ "theme": "nord", "servers": [], "theme": "dracula" }', "theme", "gruvbox")).toThrow('"theme" is in the file twice');
  });

  test("refuses text that is not a JSON object", () => {
    expect(() => setSettingInText("[]", "theme", "nord")).toThrow("not a JSON object");
    expect(() => setSettingInText('{ "servers": [ }', "theme", "nord")).toThrow("not a JSON object");
    expect(() => setSettingInText('{ "a": 1, }', "theme", "nord")).toThrow("not a JSON object");
  });
});

describe("saveSettingInFile", () => {
  test("creates a missing file and its folder, and loadConfig reads it back", () => {
    const path = join(tempDir("settings-file"), "honk", "config.json");
    saveSettingInFile(path, "theme", "nord");
    expect(readFileSync(path, "utf-8")).toBe('{\n  "theme": "nord"\n}\n');
    expect(loadConfig(["--config", path]).theme).toBe("nord");
  });

  test("taking a key out of a missing file creates nothing", () => {
    const path = join(tempDir("settings-file"), "config.json");
    saveSettingInFile(path, "bell", undefined);
    expect(existsSync(path)).toBe(false);
  });

  test("a value the setting refuses leaves the file as it was", () => {
    const path = join(tempDir("settings-file"), "config.json");
    writeFileSync(path, '{ "servers": [] }\n');
    expect(() => saveSettingInFile(path, "nickColumnMax", 40)).toThrow('"nickColumnMax" must be a whole number from 8 to 32, not 40');
    expect(readFileSync(path, "utf-8")).toBe('{ "servers": [] }\n');
  });

  test("keeps a private config private", () => {
    const path = join(tempDir("settings-file"), "config.json");
    writeFileSync(path, '{ "servers": [ { "host": "irc.libera.chat", "password": "hunter2" } ] }\n');
    chmodSync(path, 0o600);
    saveSettingInFile(path, "bell", true);
    expect((statSync(path).mode & 0o777).toString(8)).toBe("600");
  });

  test("writes through a symlink and keeps the link", () => {
    const dir = tempDir("settings-file");
    const real = join(dir, "dotfiles-config.json");
    const link = join(dir, "config.json");
    writeFileSync(real, '{ "servers": [] }\n');
    symlinkSync(real, link);
    saveSettingInFile(link, "theme", "nord");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(real, "utf-8")).toBe('{ "theme": "nord", "servers": [] }\n');
  });
});

test("readSettingsFile: the file's settings, none for a missing file, and an error for a broken one", () => {
  const dir = tempDir("settings-file");
  const path = join(dir, "config.json");
  expect(readSettingsFile(path).bell).toBeUndefined();
  writeFileSync(path, '{ "bell": true, "joinPart": "smart" }');
  expect(readSettingsFile(path)).toMatchObject({ bell: true, joinPart: "smart", density: undefined });
  writeFileSync(path, '{ "bell": "yes" }');
  expect(() => readSettingsFile(path)).toThrow('"bell" must be true or false');
});

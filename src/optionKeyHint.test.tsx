import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { applyPlatform, keyName } from "./keys.ts";
import { optionKeyHint } from "./optionKeyHint.ts";
import { description, SLASH_COMMANDS } from "./irc/commands.ts";
import { IrcManager } from "./irc/manager.ts";
import { renderApp } from "./testApp.tsx";
import { statusHints } from "./ui/statusHints.ts";

let destroy: (() => void) | undefined;

afterEach(() => {
  destroy?.();
  destroy = undefined;
  applyPlatform("linux");
});

const HINT = '"¬" is what Option+L types';

/** honk with one server it does not connect to, rendered, on `platform`. */
async function honk(platform: NodeJS.Platform) {
  applyPlatform(platform);
  const manager = new IrcManager();
  manager.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: 1, tls: false, nick: "goose", channels: [], autoConnect: false });
  const app = await renderApp({ off: "no log in this test" }, manager);
  destroy = () => void app.destroy();
  return app;
}

test("on macOS, the Option+L character in an empty input says why, once, and stays typed", async () => {
  const app = await honk("darwin");
  await act(async () => app.mockInput.typeText("¬"));
  let s = await app.screenUntil((x) => x.includes(HINT));
  expect(s).toContain("To open the channel list with Option+L");
  await act(async () => app.mockInput.pressBackspace());
  await act(async () => app.mockInput.typeText("¬"));
  s = await app.screen();
  expect(s.split(HINT)).toHaveLength(2);
  expect(s).toContain("❯ ¬");
});

test("the character after other text is only a character", async () => {
  const app = await honk("darwin");
  await act(async () => app.mockInput.typeText("a¬"));
  const s = await app.screenUntil((x) => x.includes("a¬"));
  expect(s).not.toContain(HINT);
});

test("off macOS, the character is only a character", async () => {
  const app = await honk("linux");
  await act(async () => app.mockInput.typeText("¬"));
  const s = await app.screenUntil((x) => x.includes("¬"));
  expect(s).not.toContain(HINT);
});

test("each Option key honk uses has its character", () => {
  applyPlatform("darwin");
  expect(optionKeyHint("∑")).toContain("To close this buffer with Option+W");
  expect(optionKeyHint("¡")).toContain("Option+1");
  expect(optionKeyHint("™")).toContain("go to pin 2");
  expect(optionKeyHint("ª")).toContain("Option+9");
  expect(optionKeyHint("é")).toBeUndefined();
  // A UK Mac types "£" with Shift+3, and ISO keyboards have a "§" key.
  expect(optionKeyHint("£")).toBeUndefined();
  expect(optionKeyHint("§")).toBeUndefined();
});

test("keys are named Option on macOS and Alt elsewhere", () => {
  const all = { sidebarFits: true, nicklistFits: true, canListChannels: true, pinCount: 3, update: null };
  const keys = () => statusHints(all, 200).map((h) => h.key);
  expect(keyName("listChannels")).toBe("Alt+L");
  expect(keys()).toContain("Alt+1-3");
  applyPlatform("darwin");
  expect(keyName("listChannels")).toBe("Option+L");
  expect(description(SLASH_COMMANDS.find((c) => c.name === "list")!)).toBe("List and search this server's channels. Also Option+L");
  expect(keys()).toEqual(expect.arrayContaining(["Option+U", "Option+L", "Option+1-3"]));
});

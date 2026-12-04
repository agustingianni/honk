import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { applyBindings, applyPlatform, keyName, resolveBindings } from "./keys.ts";
import { OPTION_CHARS, optionKeyHint } from "./optionKeyHint.ts";
import { DEFAULT_BINDINGS } from "./keys.ts";
import { description, SLASH_COMMANDS } from "./irc/commands.ts";
import { oneServer, renderApp } from "./testApp.tsx";
import { leaderHints, statusHints } from "./ui/statusHints.ts";
import { glyphs } from "./ui/glyphs.ts";

let destroy: (() => void) | undefined;

afterEach(() => {
  destroy?.();
  destroy = undefined;
  applyPlatform("linux");
  applyBindings();
});

const HINT = '"¬" is what Option+L types';

/** honk with one server it does not connect to, rendered, on `platform`. */
async function honk(platform: NodeJS.Platform) {
  applyPlatform(platform);
  const app = await renderApp({ off: "no log in this test" }, oneServer());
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
  expect(optionKeyHint("˙")).toContain("Option+H");
  expect(optionKeyHint("¡")).toContain("Option+1");
  expect(optionKeyHint("™")).toContain("go to pin 2");
  expect(optionKeyHint("ª")).toContain("Option+9");
  expect(optionKeyHint("é")).toBeUndefined();
  // A UK Mac types "£" with Shift+3, and ISO keyboards have a "§" key.
  expect(optionKeyHint("£")).toBeUndefined();
  expect(optionKeyHint("§")).toBeUndefined();
});

test("hints name Alt keys, or on macOS the keys after the leader, since Option types characters there", () => {
  const all = { sidebarFits: true, nicklistFits: true, canListChannels: true, pinCount: 3, update: null };
  const keys = () => statusHints(all, 200).map((h) => h.key);
  expect(keyName("listChannels")).toBe("Alt+L");
  expect(keys()).toContain("Alt+1-3");
  applyPlatform("darwin");
  expect(keyName("listChannels")).toBe("Ctrl+X L");
  expect(description(SLASH_COMMANDS.find((c) => c.name === "list")!)).toBe("List and search this server's channels. Also Ctrl+X L");
  expect(keys()).toEqual(expect.arrayContaining(["^X U", "^X L", `^X ${glyphs.upDown}`, "^X 1-3"]));
  // With no keys after the leader, Option keys again.
  applyBindings(resolveBindings({ leader: [] }));
  expect(keys()).toEqual(expect.arrayContaining(["Option+U", "Option+L", "Option+1-3"]));
});

test("while the leader key waits, the status bar lists the keys that can come next", () => {
  const all = { sidebarFits: true, nicklistFits: true, canListChannels: true, pinCount: 3 };
  expect(leaderHints(all, 200).map((h) => `${h.key} ${h.label}`)).toEqual([
    "^X then",
    `${glyphs.upDown} switch`,
    "1-3 pins",
    "U users",
    "L channels",
    "W close",
    "Esc cancel",
  ]);
  // No pins, no user list room: those go.
  const keys = leaderHints({ ...all, pinCount: 0, nicklistFits: false }, 200).map((h) => h.key);
  expect(keys).not.toContain("U");
  expect(keys.some((k) => k.startsWith("1"))).toBe(false);
});

test("every default Option key with a letter or digit has its character, except the ones left out on purpose", () => {
  // Option+U is a dead key; "£" (Option+3) and "§" (Option+6) are typed without Option elsewhere.
  const leftOut = new Set(["u", "3", "6"]);
  const covered = new Set(Object.values(OPTION_CHARS));
  const missing = Object.values(DEFAULT_BINDINGS)
    .flatMap((b) => b.keys)
    .map((k) => /^alt\+([a-z0-9])$/.exec(k)?.[1])
    .filter((c): c is string => c !== undefined && !leftOut.has(c) && !covered.has(c));
  expect(missing).toEqual([]);
});

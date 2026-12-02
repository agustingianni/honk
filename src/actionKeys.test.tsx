import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { IrcManager } from "./irc/manager.ts";
import { renderApp } from "./testApp.tsx";

let destroy: (() => void) | undefined;

afterEach(() => {
  destroy?.();
  destroy = undefined;
});

async function honk() {
  const manager = new IrcManager();
  manager.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: 1, tls: false, nick: "goose", channels: [], autoConnect: false });
  const app = await renderApp({ off: "no log in this test" }, manager);
  destroy = () => void app.destroy();
  return app;
}

/** The input line on screen, from the prompt arrow on. */
const inputLine = (screen: string) => screen.split("\n").find((l) => l.includes("❯"))?.trim() ?? "";

// The input has its own Ctrl+B (cursor left), Ctrl+F (cursor right) and Ctrl+K (delete
// to the end). A key that runs one of honk's actions must not also do those.
test.each([
  ["Ctrl+B", "b", false],
  ["Ctrl+F", "f", true],
  ["Ctrl+K", "k", true],
] as const)("%s runs its action and leaves the input as it was", async (_, letter, opensOmnibox) => {
  const app = await honk();
  await act(async () => app.mockInput.typeText("abcdef"));
  for (let i = 0; i < 3; i++) await act(async () => app.mockInput.pressArrow("left"));
  await act(async () => app.mockInput.pressKey(letter, { ctrl: true }));
  if (opensOmnibox) {
    await app.screenUntil((s) => s.includes("Search your chat logs") || s.includes("Jump to buffer"));
    await app.escape();
  }
  await act(async () => app.mockInput.typeText("X"));
  const s = await app.screenUntil((x) => inputLine(x).includes("X"));
  expect(inputLine(s)).toEndWith("❯ abcXdef");
});

import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { oneServer, renderApp } from "./testApp.tsx";
import { glyphs } from "./ui/glyphs.ts";

let destroy: (() => void) | undefined;

afterEach(() => {
  destroy?.();
  destroy = undefined;
});

/** The input line on screen, from the prompt on. */
const inputLine = (screen: string) => {
  const line = screen.split("\n").find((l) => l.includes(` ${glyphs.prompt} `)) ?? "";
  return line.slice(line.indexOf(glyphs.prompt)).trim();
};

type Press = (app: Awaited<ReturnType<typeof renderApp>>) => void;

// The input has keys of its own: Ctrl+B and Ctrl+F move the cursor, Ctrl+K deletes to
// the end, Shift+Up selects. A key that runs one of honk's actions must not also do those.
test.each<[string, Press, (screen: string) => boolean, boolean]>([
  ["Ctrl+B hides the sidebar", (app) => app.mockInput.pressKey("b", { ctrl: true }), (s) => !s.includes("CHATS"), false],
  ["Ctrl+F opens the log search", (app) => app.mockInput.pressKey("f", { ctrl: true }), (s) => s.includes("Search your chat logs"), true],
  ["Ctrl+K opens the omnibox", (app) => app.mockInput.pressKey("k", { ctrl: true }), (s) => s.includes("Jump to buffer"), true],
  ["Shift+Up scrolls the chat", (app) => app.mockInput.pressArrow("up", { shift: true }), () => true, false],
])("%s, and leaves the input as it was", async (_, press, ran, closeAfter) => {
  const app = await renderApp({ off: "no log in this test" }, oneServer());
  destroy = () => void app.destroy();
  await act(async () => app.mockInput.typeText("abcdef"));
  for (let i = 0; i < 3; i++) await act(async () => app.mockInput.pressArrow("left"));
  await act(async () => press(app));
  await app.screenUntil(ran);
  if (closeAfter) await app.escape();
  await act(async () => app.mockInput.typeText("X"));
  const s = await app.screenUntil((x) => inputLine(x).includes("X"));
  expect(inputLine(s)).toBe(`${glyphs.prompt} abcXdef`);
});

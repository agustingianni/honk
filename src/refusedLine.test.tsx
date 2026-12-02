import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { inputLine, oneServer, renderApp } from "./testApp.tsx";
import { glyphs } from "./ui/glyphs.ts";

// A line honk refuses at once, with an error and nothing sent, stays in the input (#420).

let destroy: (() => void) | undefined;

afterEach(() => {
  destroy?.();
  destroy = undefined;
});

/** honk with one server it never connects to, with `text` typed in the input. */
async function typed(text: string) {
  const app = await renderApp({ off: "no log in this test" }, oneServer());
  destroy = () => void app.destroy();
  await act(async () => app.mockInput.typeText(text));
  return app;
}

type App = Awaited<ReturnType<typeof typed>>;

/** Presses Enter, waits for `reply` on screen, then types "!": the input line after that. */
async function enterThenType(app: App, reply: string): Promise<string> {
  await act(async () => app.mockInput.pressEnter());
  await app.screenUntil((s) => s.includes(reply));
  await act(async () => app.mockInput.typeText("!"));
  return inputLine(await app.screenUntil((s) => inputLine(s).includes("!")));
}

test("text while not connected stays in the input, with the cursor at its end", async () => {
  const app = await typed("hello bob");
  expect(await enterThenType(app, "Not connected")).toBe(`${glyphs.prompt} hello bob!`);
});

test("Enter with the cursor inside a refused line puts the cursor at its end", async () => {
  const app = await typed("hello bob");
  for (let i = 0; i < 3; i++) await act(async () => app.mockInput.pressArrow("left"));
  expect(await enterThenType(app, "Not connected")).toBe(`${glyphs.prompt} hello bob!`);
});

test("a command with a normal reply empties the input", async () => {
  const app = await typed("/help");
  expect(await enterThenType(app, "/quit - Quit the app")).toBe(`${glyphs.prompt} !`);
});

test("a refused line with a password, such as /oper, still empties the input", async () => {
  const app = await typed("/oper admin hunter2");
  expect(await enterThenType(app, "Not connected")).toBe(`${glyphs.prompt} !`);
});

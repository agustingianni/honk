import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { oneServer, renderApp } from "./testApp.tsx";
import { glyphs } from "./ui/glyphs.ts";

// A line honk refuses at once, with an error and nothing sent, stays in the input (#420).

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

async function typeAndEnter(text: string) {
  const app = await renderApp({ off: "no log in this test" }, oneServer());
  destroy = () => void app.destroy();
  await act(async () => app.mockInput.typeText(text));
  await act(async () => app.mockInput.pressEnter());
  return app;
}

test("text while not connected stays in the input, with the cursor at its end", async () => {
  const app = await typeAndEnter("hello bob");
  await app.screenUntil((s) => s.includes("Not connected"));
  await act(async () => app.mockInput.typeText("!"));
  const s = await app.screenUntil((x) => inputLine(x).includes("!"));
  expect(inputLine(s)).toBe(`${glyphs.prompt} hello bob!`);
});

test("Enter with the cursor inside a refused line puts the cursor at its end", async () => {
  const app = await renderApp({ off: "no log in this test" }, oneServer());
  destroy = () => void app.destroy();
  await act(async () => app.mockInput.typeText("hello bob"));
  for (let i = 0; i < 3; i++) await act(async () => app.mockInput.pressArrow("left"));
  await act(async () => app.mockInput.pressEnter());
  await app.screenUntil((s) => s.includes("Not connected"));
  await act(async () => app.mockInput.typeText("!"));
  const s = await app.screenUntil((x) => inputLine(x).includes("!"));
  expect(inputLine(s)).toBe(`${glyphs.prompt} hello bob!`);
});

test("a command with a normal reply empties the input", async () => {
  const app = await typeAndEnter("/help");
  await app.screenUntil((s) => s.includes("/quit - Quit the app"));
  await act(async () => app.mockInput.typeText("!"));
  const s = await app.screenUntil((x) => inputLine(x).includes("!"));
  expect(inputLine(s)).toBe(`${glyphs.prompt} !`);
});

test("a refused line with a password, such as /oper, still empties the input", async () => {
  const app = await typeAndEnter("/oper admin hunter2");
  await app.screenUntil((s) => s.includes("Not connected"));
  await act(async () => app.mockInput.typeText("!"));
  const s = await app.screenUntil((x) => inputLine(x).includes("!"));
  expect(inputLine(s)).toBe(`${glyphs.prompt} !`);
});

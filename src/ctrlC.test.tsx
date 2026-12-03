import { afterEach, beforeEach, expect, type Mock, spyOn, test } from "bun:test";
import { act } from "react";
import type { LogSearch } from "./ui/logSearch.ts";
import { renderApp } from "./testApp.tsx";

/** Ctrl+C closes the omnibox or the image preview, as in fzf, and quits only over the chat. */

const noLog: LogSearch = { off: "no log in this test" };

let exit: Mock<typeof process.exit>;

beforeEach(() => {
  // quit() ends with process.exit: here it only counts.
  exit = spyOn(process, "exit").mockImplementation((() => {}) as typeof process.exit);
});

afterEach(() => {
  exit.mockRestore();
});

const ctrlC = (app: Awaited<ReturnType<typeof renderApp>>) =>
  act(async () => app.mockInput.pressKey("c", { ctrl: true }));

test("Ctrl+C closes the omnibox and does not quit; a second Ctrl+C quits", async () => {
  const app = await renderApp(noLog);
  await act(async () => app.mockInput.pressKey("k", { ctrl: true }));
  expect(await app.screenUntil((s) => s.includes("Jump to buffer"))).toContain("Jump to buffer");

  await ctrlC(app);
  expect(await app.screen()).not.toContain("Jump to buffer");
  expect(exit).not.toHaveBeenCalled();

  // quit() destroys the renderer itself.
  await ctrlC(app);
  expect(exit).toHaveBeenCalledWith(0);
});

test("Ctrl+C closes the image preview and does not quit", async () => {
  const app = await renderApp(noLog, undefined, { imageProtocol: "blocks" });
  try {
    // On the welcome screen, "/" opens the omnibox, and the rest goes into its input.
    await act(async () => app.mockInput.typeText("/"));
    await act(async () => app.mockInput.typeText("preview http://127.0.0.1/cat.png"));
    await act(async () => app.mockInput.pressEnter());
    await app.screenUntil((s) => s.includes("any key closes"));

    await ctrlC(app);
    expect(await app.screen()).not.toContain("any key closes");
    expect(exit).not.toHaveBeenCalled();
  } finally {
    await app.destroy();
  }
});

import { expect, test } from "bun:test";
import { act } from "react";
import type { LogSearch } from "./ui/logSearch.ts";
import { renderApp } from "./testApp.tsx";

/** Ctrl+C closes the omnibox or the image preview, as in fzf, and quits only over the chat. */

const noLog: LogSearch = { off: "no log in this test" };

const ctrlC = (app: Awaited<ReturnType<typeof renderApp>>) =>
  act(async () => app.mockInput.pressKey("c", { ctrl: true }));

test("Ctrl+C closes the omnibox and does not quit; a second Ctrl+C quits", async () => {
  const app = await renderApp(noLog);
  try {
    await act(async () => app.mockInput.pressKey("k", { ctrl: true }));
    expect(await app.screenUntil((s) => s.includes("Jump to buffer"))).toContain("Jump to buffer");

    await ctrlC(app);
    expect(await app.screen()).not.toContain("Jump to buffer");
    expect(app.renderer.isDestroyed).toBe(false);

    // Quitting destroys the renderer. index.tsx exits once it has closed.
    await ctrlC(app);
    expect(app.renderer.isDestroyed).toBe(true);
  } finally {
    if (!app.renderer.isDestroyed) await app.destroy();
  }
});

test("Ctrl+C closes the image preview and does not quit", async () => {
  // The image never comes: no request goes out, and the box stays as it opened.
  const app = await renderApp(noLog, undefined, { imageProtocol: "blocks", loadImage: () => new Promise(() => {}) });
  try {
    // On the welcome screen, "/" opens the omnibox, and the rest goes into its input.
    await act(async () => app.mockInput.typeText("/"));
    await act(async () => app.mockInput.typeText("preview https://i.example.com/cat.png"));
    await act(async () => app.mockInput.pressEnter());
    await app.screenUntil((s) => s.includes("any key closes"));

    await ctrlC(app);
    expect(await app.screen()).not.toContain("any key closes");
    expect(app.renderer.isDestroyed).toBe(false);
  } finally {
    await app.destroy();
  }
});

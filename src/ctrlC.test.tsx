import { expect, test } from "bun:test";
import { act } from "react";
import type { LogSearch } from "./ui/logSearch.ts";
import { inputLine, oneServer, renderApp } from "./testApp.tsx";

/**
 * Ctrl+C closes the omnibox or the image preview, as in fzf. Over the chat it clears
 * the input, and Up brings the text back. On an empty input it asks for a second
 * press, and only that one quits.
 */

const noLog: LogSearch = { off: "no log in this test" };

const ctrlC = (app: Awaited<ReturnType<typeof renderApp>>) =>
  act(async () => app.mockInput.pressKey("c", { ctrl: true }));

test("Ctrl+C closes the omnibox and does not quit; with no servers, the next Ctrl+C quits", async () => {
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

test("Ctrl+C clears the text in the input and does not quit; Up brings the text back", async () => {
  const app = await renderApp(noLog, oneServer());
  try {
    await act(async () => app.mockInput.typeText("hello wor"));
    expect(inputLine(await app.screen())).toBe("❯ hello wor");

    await ctrlC(app);
    const screen = await app.screen();
    expect(inputLine(screen)).not.toContain("hello wor");
    expect(screen).not.toContain("again to quit");
    expect(app.renderer.isDestroyed).toBe(false);

    await act(async () => app.mockInput.pressArrow("up"));
    expect(inputLine(await app.screen())).toBe("❯ hello wor");
  } finally {
    await app.destroy();
  }
});

test("Ctrl+C on an empty input says to press it again, and the second press quits", async () => {
  const app = await renderApp(noLog, oneServer());
  try {
    await ctrlC(app);
    expect(await app.screen()).toContain("press Ctrl+C again to quit");
    expect(app.renderer.isDestroyed).toBe(false);

    await ctrlC(app);
    expect(app.renderer.isDestroyed).toBe(true);
  } finally {
    if (!app.renderer.isDestroyed) await app.destroy();
  }
});

test("Ctrl+C on text, then on the empty input, then again: only the third press quits", async () => {
  const app = await renderApp(noLog, oneServer());
  try {
    await act(async () => app.mockInput.typeText("hi"));
    await ctrlC(app);
    await ctrlC(app);
    expect(await app.screen()).toContain("press Ctrl+C again to quit");
    expect(app.renderer.isDestroyed).toBe(false);
    await ctrlC(app);
    expect(app.renderer.isDestroyed).toBe(true);
  } finally {
    if (!app.renderer.isDestroyed) await app.destroy();
  }
});

test("a key between two Ctrl+C presses on the empty input: the second one asks again", async () => {
  const app = await renderApp(noLog, oneServer());
  try {
    await ctrlC(app);
    await act(async () => app.mockInput.typeText("a"));
    expect(await app.screen()).not.toContain("again to quit");
    await act(async () => app.mockInput.pressBackspace());
    await ctrlC(app);
    expect(await app.screen()).toContain("press Ctrl+C again to quit");
    expect(app.renderer.isDestroyed).toBe(false);
  } finally {
    if (!app.renderer.isDestroyed) await app.destroy();
  }
});

test("Ctrl+C right after the leader clears the input, and the leader stops waiting", async () => {
  const app = await renderApp(noLog, oneServer());
  try {
    await act(async () => app.mockInput.typeText("hello"));
    await act(async () => app.mockInput.pressKey("x", { ctrl: true }));
    await ctrlC(app);
    expect(inputLine(await app.screen())).not.toContain("hello");
    // "w" is a letter again, not <leader>w.
    await act(async () => app.mockInput.typeText("w"));
    expect(inputLine(await app.screen())).toBe("❯ w");
  } finally {
    await app.destroy();
  }
});

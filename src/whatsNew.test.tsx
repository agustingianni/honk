/**
 * The omnibox's "App: What's New in v0.3.0": it shows only when the update check found
 * a newer release, and opens its release notes, or shows the link when honk cannot open one.
 */

import { expect, test } from "bun:test";
import { act } from "react";
import { oneServer, renderApp } from "./testApp.tsx";
import type { LogSearch } from "./ui/logSearch.ts";
import { releaseNotesUrl } from "./version.ts";
import { findBuffer } from "./irc/buffers.ts";

const NO_LOG: LogSearch = { off: "not in this test" };
const NOTES = releaseNotesUrl("v0.3.0");

/** Renders App with "alpha" on screen, opens the omnibox, and types `query`. */
async function omnibox(query: string, opts: { update?: boolean; openLink?: (url: string) => void } = {}) {
  const manager = oneServer();
  manager.setActive("alpha", "*status");
  if (opts.update) manager.showUpdate({ latest: "v0.3.0", upgradeable: true }, []);
  const app = await renderApp(NO_LOG, manager, opts.openLink ? { openLink: opts.openLink } : {});
  await act(async () => app.mockInput.pressKey("o", { ctrl: true }));
  await act(async () => app.mockInput.typeText(query));
  return app;
}

test("with no newer release, there is no What's New row", async () => {
  const app = await omnibox(">app:");
  try {
    const screen = await app.screen();
    expect(screen).toContain("App: Check for Updates");
    expect(screen).not.toContain("What's New");
  } finally {
    app.destroy();
  }
});

test("with a newer release, the row opens its release notes", async () => {
  const opened: string[] = [];
  const app = await omnibox(">what", { update: true, openLink: (url) => opened.push(url) });
  try {
    expect(await app.screen()).toContain("App: What's New in v0.3.0");
    await act(async () => app.mockInput.pressEnter());
    expect(opened).toEqual([NOTES]);
  } finally {
    app.destroy();
  }
});

test("with no way to open a link, the row shows the link in the buffer on screen", async () => {
  const app = await omnibox(">what", { update: true });
  try {
    await act(async () => app.mockInput.pressEnter());
    const lines = findBuffer(app.manager.getSnapshot().servers[0]!, "*status")!.messages.map((m) => m.text);
    expect(lines).toContain(`What's new in v0.3.0: ${NOTES}`);
  } finally {
    app.destroy();
  }
});

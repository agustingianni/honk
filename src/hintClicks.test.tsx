import { afterEach, expect, onTestFinished, test } from "bun:test";
import { act } from "react";
import { oneServer, renderApp } from "./testApp.tsx";
import { cellOf } from "./testFixtures.ts";
import { LEADER_TIMEOUT_MS } from "./keys.ts";
import { DOUBLE_CLICK_MS, stopClickClock } from "./ui/Clickable.tsx";
import { isLeaderWaiting } from "./ui/leader.ts";

// A click on a key hint in the status bar does what the key does, for people without a
// keyboard, such as on a phone.

let destroy: (() => void) | undefined;

afterEach(() => {
  destroy?.();
  destroy = undefined;
});

type App = Awaited<ReturnType<typeof renderApp>>;

async function start(): Promise<App> {
  const app = await renderApp({ off: "no log in this test" }, oneServer());
  destroy = () => void app.destroy();
  return app;
}

/** Clicks the hint whose words are `words`, such as "^B sidebar", in the status bar. */
async function clickHint(app: App, words: string): Promise<void> {
  const { x, y } = cellOf((await app.screen()).split("\n"), words);
  await act(() => app.mockMouse.click(x, y));
}

test("a click on ^B sidebar hides the sidebar, as Ctrl+B does", async () => {
  const app = await start();
  await app.screenUntil((s) => s.includes("CHATS"));
  await clickHint(app, "^B sidebar");
  await app.screenUntil((s) => !s.includes("CHATS"));
});

test("a click on ^O omnibox opens the omnibox", async () => {
  const app = await start();
  await clickHint(app, "^O omnibox");
  await app.screenUntil((s) => s.includes("Jump to buffer"));
});

test("a click on ^X more shows the keys after the leader, and those are clickable too", async () => {
  const app = await start();
  await clickHint(app, "^X more");
  await app.screenUntil((s) => s.includes("Esc cancel"));
  expect(isLeaderWaiting()).toBe(true);
  // Finding the next hint on a phone takes longer than a key: the leader still waits.
  await act(() => Bun.sleep(LEADER_TIMEOUT_MS + 100));
  expect(isLeaderWaiting()).toBe(true);
  await clickHint(app, "M mentions");
  await app.screenUntil((s) => s.includes("Filter your mentions"));
  expect(isLeaderWaiting()).toBe(false);
});

test("a double-click on ^X more runs no key after the leader that moved under the mouse", async () => {
  const app = await start();
  const { x, y } = cellOf((await app.screen()).split("\n"), "^X more");
  // The clock stands still: the second click stays "right after" on a slow machine.
  onTestFinished(stopClickClock());
  await act(() => app.mockMouse.click(x, y));
  await act(() => app.mockMouse.click(x, y));
  await act(() => Bun.sleep(DOUBLE_CLICK_MS));
  const s = await app.screen();
  expect(s).toContain("Esc cancel");
  // The second click landed on "M mentions".
  expect(s).not.toContain("Filter your mentions");
  expect(isLeaderWaiting()).toBe(true);
});

test("a click on Esc cancel ends the leader's wait and does nothing else", async () => {
  const app = await start();
  await clickHint(app, "^X more");
  await app.screenUntil((s) => s.includes("Esc cancel"));
  await act(() => Bun.sleep(DOUBLE_CLICK_MS));
  await clickHint(app, "Esc cancel");
  const s = await app.screenUntil((x) => x.includes("^X more"));
  expect(s).toContain("CHATS");
  expect(isLeaderWaiting()).toBe(false);
});

test("in the settings, which take their own keys, ^B sidebar does nothing, as its key does", async () => {
  const app = await start();
  await act(async () => app.mockInput.typeText("/settings\r"));
  await app.screenUntil((s) => s.includes("Esc: close"));
  await clickHint(app, "^B sidebar");
  await act(async () => Bun.sleep(50));
  await app.escape();
  await app.screenUntil((s) => s.includes("CHATS"));
});

import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { FakeIrcd } from "../dev/fakeircd/server.ts";
import { until } from "../dev/fakeircd/testing.ts";
import { IrcManager } from "./irc/manager.ts";
import { cellOf } from "./testFixtures.ts";
import { renderApp } from "./testApp.tsx";
import { DOUBLE_CLICK_MS } from "./ui/Clickable.tsx";

/** A click outside the omnibox closes it, as on a web page. */

let irc: FakeIrcd;
let manager: IrcManager;
let destroy: (() => void) | undefined;

afterEach(async () => {
  destroy?.();
  destroy = undefined;
  manager?.disconnectAll();
  await irc?.stop();
});

const OPEN = "Jump to buffer";

/** honk as "goose" in #rust and #go on "alpha", reading #rust, with the App on screen. */
async function inRust() {
  irc = await FakeIrcd.start({ network: "alpha" });
  manager = new IrcManager();
  manager.addServer({
    id: "alpha",
    name: "alpha",
    host: "127.0.0.1",
    port: irc.port,
    tls: false,
    nick: "goose",
    channels: ["#rust", "#go"],
    autoConnect: false,
  });
  await manager.connectServer("alpha");
  await until(() => manager.getSnapshot().servers[0]!.buffers["#go"] !== undefined);
  await act(async () => manager.setActive("alpha", "#rust"));
  const app = await renderApp({ off: "no log in this test" }, manager);
  destroy = app.destroy;
  return app;
}

type App = Awaited<ReturnType<typeof inRust>>;

/** Opens the omnibox with Ctrl+K, and waits until a click may close it. */
async function openOmnibox(app: App, wait = DOUBLE_CLICK_MS + 50): Promise<string[]> {
  await act(async () => app.mockInput.pressKey("k", { ctrl: true }));
  await act(async () => {
    await Bun.sleep(wait);
  });
  return (await app.screenUntil((s) => s.includes(OPEN))).split("\n");
}

async function clickAt(app: App, at: { x: number; y: number }): Promise<string> {
  await act(() => app.mockMouse.click(at.x, at.y));
  return app.screen();
}

test("a click on the sidebar closes the omnibox, and does not switch to the row under it", async () => {
  const app = await inRust();
  // The sidebar's #go, found before the omnibox lists #go too.
  const go = cellOf((await app.screenUntil((s) => s.includes("#go"))).split("\n"), "#go");
  await openOmnibox(app);

  expect(await clickAt(app, go)).not.toContain(OPEN);
  expect(manager.getSnapshot().active).toEqual({ serverId: "alpha", buffer: "#rust" });
});

test("a click in the omnibox, but not on a row, leaves it open", async () => {
  const app = await inRust();
  const rows = await openOmnibox(app);

  expect(await clickAt(app, cellOf(rows, OPEN))).toContain(OPEN);
});

test("a click right after the omnibox opens leaves it open: the second half of a double-click", async () => {
  const app = await inRust();
  const go = cellOf((await app.screenUntil((s) => s.includes("#go"))).split("\n"), "#go");
  await openOmnibox(app, 0);

  expect(await clickAt(app, go)).toContain(OPEN);
});

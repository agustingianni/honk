import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { FakeIrcd } from "../dev/fakeircd/server.ts";
import { until } from "../dev/fakeircd/testing.ts";
import { IrcManager } from "./irc/manager.ts";
import { oneServer, renderApp } from "./testApp.tsx";
import { findBuffer } from "./irc/buffers.ts";

/** "Show Only Pinned and Unread" in the sidebar (#272), through the whole App. */

let destroy: (() => void) | undefined;
let irc: FakeIrcd | undefined;
let live: IrcManager | undefined;

afterEach(async () => {
  destroy?.();
  destroy = undefined;
  live?.disconnectAll();
  live = undefined;
  await irc?.stop();
  irc = undefined;
});

/** honk with server alpha (not connected) and the read DMs erin and zed, on erin. */
async function withDms(props: Parameters<typeof renderApp>[2] = {}) {
  const manager = oneServer();
  manager.openDm("alpha", "erin");
  manager.openDm("alpha", "zed");
  manager.setActive("alpha", "erin");
  const app = await renderApp({ off: "no log in this test" }, manager, props);
  destroy = () => void app.destroy();
  return app;
}

/** The sidebar's column of the screen: its first 20 cells of each row. */
const sidebar = (screen: string) => screen.split("\n").map((row) => row.slice(0, 20)).join("\n");

test("Alt+H hides the read Buffers and saves the choice; Alt+H again shows them all", async () => {
  const saved: boolean[] = [];
  const app = await withDms({ onHideReadChanged: (on) => void saved.push(on) });
  await app.screenUntil((s) => sidebar(s).includes(" zed"));
  await act(async () => app.mockInput.pressKey("h", { meta: true }));
  const s = await app.screenUntil((x) => !sidebar(x).includes(" zed"));
  expect(sidebar(s)).toContain("1 hidden");
  // The active erin and the offline server's *status stay.
  expect(sidebar(s)).toContain(" erin");
  expect(sidebar(s)).toContain("*status");
  await act(async () => app.mockInput.pressKey("h", { meta: true }));
  await app.screenUntil((x) => sidebar(x).includes(" zed"));
  expect(saved).toEqual([true, false]);
});

test("Alt+Down skips the Buffers the sidebar hides", async () => {
  const app = await withDms();
  await act(async () => app.mockInput.pressKey("h", { meta: true }));
  await app.screenUntil((x) => !sidebar(x).includes(" zed"));
  // From erin, the next one shown is *status, around the end: zed is hidden.
  await act(async () => app.mockInput.pressArrow("down", { meta: true }));
  await app.screenUntil(() => app.manager.getSnapshot().active?.buffer === "*status");
  // erin is read and no longer active, so it hides too.
  expect(sidebar(await app.screen())).toContain("2 hidden");
});

test("a start with the saved choice on shows only the Pinned and unread Buffers", async () => {
  const app = await withDms({ initialHideRead: true });
  const s = await app.screenUntil((x) => sidebar(x).includes("1 hidden"));
  expect(sidebar(s)).not.toContain(" zed");
});

test("the omnibox offers Show Only Pinned and Unread, and with it on, Show All", async () => {
  const saved: boolean[] = [];
  const app = await withDms({ onHideReadChanged: (on) => void saved.push(on) });
  await act(async () => app.mockInput.pressKey("o", { ctrl: true }));
  await act(async () => app.mockInput.typeText(">only pinned"));
  await app.screenUntil((s) => s.includes("Sidebar: Show Only Pinned and Unread"));
  await act(async () => app.mockInput.pressEnter());
  await app.screenUntil((x) => sidebar(x).includes("1 hidden"));
  await act(async () => app.mockInput.pressKey("o", { ctrl: true }));
  await act(async () => app.mockInput.typeText(">show all"));
  await app.screenUntil((s) => s.includes("Sidebar: Show All"));
  await act(async () => app.mockInput.pressEnter());
  await app.screenUntil((x) => sidebar(x).includes(" zed"));
  expect(saved).toEqual([true, false]);
});

test("a hidden Buffer shows again when a new line arrives in it", async () => {
  irc = await FakeIrcd.start();
  live = new IrcManager();
  live.addServer({ id: "fake", name: "fake", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#honk", "#zig"], autoConnect: false });
  await live.connectServer("fake");
  const server = () => live!.getSnapshot().servers[0];
  await until(() => Boolean(findBuffer(server(), "#honk") && findBuffer(server(), "#zig")));
  await act(async () => live!.setActive("fake", "#zig"));
  const app = await renderApp({ off: "no log in this test" }, live, { initialHideRead: true });
  destroy = () => void app.destroy();
  await app.screenUntil((x) => sidebar(x).includes("#zig") && !sidebar(x).includes("#honk"));
  irc.sendRaw(":alice!a@host PRIVMSG #honk :back");
  await app.screenUntil((x) => sidebar(x).includes("#honk"));
});

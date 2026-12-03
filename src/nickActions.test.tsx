import { afterEach, expect, test } from "bun:test";
import { MouseButtons } from "@opentui/core/testing";
import { act } from "react";
import { FakeIrcd } from "../dev/fakeircd/server.ts";
import { until } from "../dev/fakeircd/testing.ts";
import { IrcManager } from "./irc/manager.ts";
import { renderApp } from "./testApp.tsx";

/** A right-click on a nick (#27) opens the omnibox with that nick's actions. */

let irc: FakeIrcd;
let manager: IrcManager;
let destroy: (() => void) | undefined;

afterEach(async () => {
  destroy?.();
  destroy = undefined;
  manager?.disconnectAll();
  await irc?.stop();
});

/** honk as "goose" in #rust on "alpha", with alice there, and the App on screen. */
async function inRust() {
  irc = await FakeIrcd.start({ network: "alpha" });
  irc.setUsers("#rust", ["alice"]);
  manager = new IrcManager();
  manager.addServer({
    id: "alpha",
    name: "alpha",
    host: "127.0.0.1",
    port: irc.port,
    tls: false,
    nick: "goose",
    channels: ["#rust"],
    autoConnect: false,
  });
  await manager.connectServer("alpha");
  await until(() => manager.getSnapshot().servers[0]?.buffers["#rust"]?.users.length === 2);
  await act(async () => manager.setActive("alpha", "#rust"));
  const app = await renderApp({ off: "no log in this test" }, manager);
  destroy = app.destroy;
  return app;
}

/** The cell of `text` on screen, in the user list (the rightmost match). */
function cellOf(screen: string, text: string): { x: number; y: number } {
  const rows = screen.split("\n");
  const y = rows.findIndex((row) => row.lastIndexOf(text) > 60);
  expect(y).toBeGreaterThanOrEqual(0);
  return { x: rows[y]!.lastIndexOf(text), y };
}

test("a right-click on a user list row opens the omnibox with Message and Whois", async () => {
  const app = await inRust();
  const at = cellOf(await app.screenUntil((s) => s.includes("USERS (2)")), "alice");
  await act(() => app.mockMouse.click(at.x, at.y, MouseButtons.RIGHT));
  const screen = await app.screen();
  expect(screen).toContain("Message alice");
  expect(screen).toContain("Whois alice");
  // Not the DM: a left-click opens that.
  expect(manager.getSnapshot().servers[0]?.buffers["alice"]).toBeUndefined();
});

test("a right-click on your own row offers only Whois", async () => {
  const app = await inRust();
  const at = cellOf(await app.screenUntil((s) => s.includes("USERS (2)")), "goose");
  await act(() => app.mockMouse.click(at.x, at.y, MouseButtons.RIGHT));
  const screen = await app.screen();
  expect(screen).toContain("Whois goose");
  expect(screen).not.toContain("Message goose");
  expect(screen).not.toContain("Ignore goose");
});

test("a left-click on a user list row still opens the DM", async () => {
  const app = await inRust();
  const at = cellOf(await app.screenUntil((s) => s.includes("USERS (2)")), "alice");
  await act(() => app.mockMouse.click(at.x, at.y));
  await app.screenUntil(() => manager.getSnapshot().active?.buffer === "alice");
  expect(await app.screen()).not.toContain("Whois alice");
});

/** Right-clicks alice in the user list and returns the screen with her actions. */
async function rightClickAlice(app: Awaited<ReturnType<typeof inRust>>): Promise<string> {
  const at = cellOf(await app.screenUntil((s) => s.includes("USERS (2)")), "alice");
  await act(() => app.mockMouse.click(at.x, at.y, MouseButtons.RIGHT));
  return app.screen();
}

test("as an operator of the channel, the actions add Op, Deop, Voice, Devoice, Kick and Ban", async () => {
  const app = await inRust();
  const before = await rightClickAlice(app);
  expect(before).not.toContain("Kick alice");
  await app.escape();

  irc.op("#rust", "goose");
  await app.screenUntil((s) => s.includes("@goose"));
  const screen = await rightClickAlice(app);
  for (const verb of ["Message", "Whois", "Ignore", "Op", "Deop", "Voice", "Devoice", "Kick", "Ban"]) {
    expect(screen).toContain(`${verb} alice`);
  }
});

test("Kick runs in the channel that was clicked", async () => {
  const app = await inRust();
  irc.op("#rust", "goose");
  await app.screenUntil((s) => s.includes("@goose"));
  await rightClickAlice(app);
  const kick = irc.waitFor((l) => l.command === "KICK");
  await act(async () => app.mockInput.typeText("kick"));
  await act(async () => app.mockInput.pressEnter());
  expect((await kick).params).toEqual(["#rust", "alice"]);
  expect(await app.screen()).not.toContain("Ban alice");
});

test("a right-click on a sender in the chat opens their actions; a left-click still opens the DM", async () => {
  const app = await inRust();
  irc.say("alice", "#rust", "hello there");
  const screen = await app.screenUntil((s) => s.includes("hello there"));
  const rows = screen.split("\n");
  const y = rows.findIndex((row) => row.includes("hello there"));
  const x = rows[y]!.indexOf("alice");
  await act(() => app.mockMouse.click(x, y, MouseButtons.RIGHT));
  const menu = await app.screen();
  expect(menu).toContain("Message alice");
  expect(menu).toContain("Whois alice");

  await app.escape();
  expect(await app.screen()).not.toContain("Whois alice");
  await act(() => app.mockMouse.click(x, y));
  await app.screenUntil(() => manager.getSnapshot().active?.buffer === "alice");
});

test("a right-click on a row of the menu runs nothing: only a left-click picks a row", async () => {
  const app = await inRust();
  const screen = await rightClickAlice(app);
  const rows = screen.split("\n");
  const y = rows.findIndex((row) => row.includes("Message alice"));
  const x = rows[y]!.indexOf("Message alice");
  await act(() => app.mockMouse.click(x, y, MouseButtons.RIGHT));
  expect(await app.screen()).toContain("Message alice");
  expect(manager.getSnapshot().servers[0]?.buffers["alice"]).toBeUndefined();

  await act(() => app.mockMouse.click(x, y));
  await app.screenUntil(() => manager.getSnapshot().active?.buffer === "alice");
});

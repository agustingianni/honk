import { afterEach, expect, test } from "bun:test";
import { type MouseButton, MouseButtons } from "@opentui/core/testing";
import { act } from "react";
import { FakeIrcd } from "../dev/fakeircd/server.ts";
import { until } from "../dev/fakeircd/testing.ts";
import { join } from "node:path";
import { IrcManager } from "./irc/manager.ts";
import { DEFAULT_LOG_SETTINGS, openLog } from "./log/log.ts";
import { tempDir } from "./testTempDir.ts";
import type { LogSearch } from "./ui/logSearch.ts";
import { cellOf } from "./testFixtures.ts";
import { renderApp } from "./testApp.tsx";
import { findBuffer } from "./irc/buffers.ts";

/** A right-click on a nick (#27) opens the omnibox with that nick's actions. */

let irc: FakeIrcd;
let manager: IrcManager;
let destroy: (() => void) | undefined;
let closeLog: (() => void) | undefined;

afterEach(async () => {
  destroy?.();
  destroy = undefined;
  closeLog?.();
  closeLog = undefined;
  manager?.disconnectAll();
  await irc?.stop();
});

/** honk as "goose" in #rust on "alpha", with alice there, and the App on screen. */
async function inRust({ dcc = false, logSearch = { off: "no log in this test" } as LogSearch } = {}) {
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
  await until(() => findBuffer(manager.getSnapshot().servers[0], "#rust")?.users.length === 2);
  await act(async () => manager.setActive("alpha", "#rust"));
  const app = await renderApp(logSearch, manager, { dcc });
  destroy = app.destroy;
  return app;
}

type App = Awaited<ReturnType<typeof inRust>>;

/** Clicks the `nth` (from 0) `text` on screen once it shows, and returns the screen after. */
async function click(app: App, text: string, button: MouseButton = MouseButtons.LEFT, nth = 0): Promise<string> {
  const screen = await app.screenUntil((s) => s.split(text).length > nth + 1);
  const at = cellOf(screen.split("\n"), text, nth);
  await act(() => app.mockMouse.click(at.x, at.y, button));
  return app.screen();
}

/** Right-clicks `nick` in the user list (its first place on screen) and returns the screen. */
const rightClick = (app: App, nick: string) => click(app, nick, MouseButtons.RIGHT);

test("a right-click on a user list row opens the omnibox with Message and Whois", async () => {
  const app = await inRust();
  const screen = await rightClick(app, "alice");
  expect(screen).toContain("Message alice");
  expect(screen).toContain("Whois alice");
  // Not the DM: a left-click opens that.
  expect(findBuffer(manager.getSnapshot().servers[0], "alice")).toBeUndefined();
});

test("a right-click on your own row offers only Whois", async () => {
  const app = await inRust();
  const screen = await rightClick(app, "goose");
  expect(screen).toContain("Whois goose");
  expect(screen).not.toContain("Message goose");
  expect(screen).not.toContain("Ignore goose");
});

test("a left-click on a user list row still opens the DM", async () => {
  const app = await inRust();
  await click(app, "alice");
  await app.screenUntil(() => manager.getSnapshot().active?.buffer === "alice");
  expect(await app.screen()).not.toContain("Whois alice");
});

test("as an operator of the channel, the actions add Op, Voice, Kick, Ban and Kickban", async () => {
  const app = await inRust();
  expect(await rightClick(app, "alice")).not.toContain("Kick alice");
  await app.escape();

  irc.op("#rust", "goose");
  await app.screenUntil((s) => s.includes("@goose"));
  const screen = await rightClick(app, "alice");
  for (const verb of ["Message", "Whois", "Ignore", "Op", "Voice", "Kick", "Ban", "Kickban"]) {
    expect(screen).toContain(`${verb} alice`);
  }
  // She has no rank to take.
  expect(screen).not.toContain("Deop alice");
});

test("Search alice's messages opens the log search with from: and on: typed", async () => {
  const log = openLog(join(tempDir("nick-search"), "logs.db"), DEFAULT_LOG_SETTINGS).log!;
  closeLog = () => log.close();
  const app = await inRust({ logSearch: log });
  await rightClick(app, "alice");
  expect(await click(app, "Search alice's messages")).toContain("from:alice on:alpha");
});

test("with DCC on, Send a File fills in /dcc send for the path", async () => {
  const app = await inRust({ dcc: true });
  expect(await rightClick(app, "alice")).toContain("Send a File to alice...");
  expect(await click(app, "Send a File to alice...")).toContain("/dcc send alice");
});

test("Kick runs in the channel that was clicked", async () => {
  const app = await inRust();
  irc.op("#rust", "goose");
  await app.screenUntil((s) => s.includes("@goose"));
  await rightClick(app, "alice");
  const kick = irc.waitFor((l) => l.command === "KICK");
  await act(async () => app.mockInput.typeText("kick"));
  await act(async () => app.mockInput.pressEnter());
  expect((await kick).params).toEqual(["#rust", "alice"]);
  expect(await app.screen()).not.toContain("Ban alice");
});

test("a right-click on a sender in the chat opens their actions; a left-click still opens the DM", async () => {
  const app = await inRust();
  irc.say("alice", "#rust", "hello there");
  // The user list row comes first on screen, then the sender of the line.
  const menu = await click(app, "alice", MouseButtons.RIGHT, 1);
  expect(menu).toContain("Message alice");
  expect(menu).toContain("Whois alice");

  await app.escape();
  expect(await app.screen()).not.toContain("Whois alice");
  await click(app, "alice", MouseButtons.LEFT, 1);
  await app.screenUntil(() => manager.getSnapshot().active?.buffer === "alice");
});

test("a right-click on a row of the menu runs nothing: only a left-click picks a row", async () => {
  const app = await inRust();
  await rightClick(app, "alice");
  expect(await click(app, "Message alice", MouseButtons.RIGHT)).toContain("Message alice");
  expect(findBuffer(manager.getSnapshot().servers[0], "alice")).toBeUndefined();

  await click(app, "Message alice");
  await app.screenUntil(() => manager.getSnapshot().active?.buffer === "alice");
});

test("a right-click on a nick inside a message, or in a /me line, opens that nick's actions", async () => {
  const app = await inRust();
  irc.say("dave", "#rust", "ask alice about it");
  // The user list row comes first on screen, then the nick in the text.
  const menu = await click(app, "alice", MouseButtons.RIGHT, 1);
  expect(menu).toContain("Message alice");
  expect(menu).toContain("Whois alice");
  expect(findBuffer(manager.getSnapshot().servers[0], "alice")).toBeUndefined();
  await app.escape();

  irc.say("alice", "#rust", "waves", { ctcp: "ACTION" });
  // "* alice waves": the third alice on screen.
  await app.screenUntil((s) => s.includes("waves"));
  expect(await click(app, "alice", MouseButtons.RIGHT, 2)).toContain("Whois alice");
});

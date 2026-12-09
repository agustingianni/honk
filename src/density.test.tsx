import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { FakeIrcd } from "../dev/fakeircd/server.ts";
import { until } from "../dev/fakeircd/testing.ts";
import { DEFAULT_APP_DISPLAY } from "./settings.ts";
import { IrcManager } from "./irc/manager.ts";
import { oneServer, renderApp } from "./testApp.tsx";
import type { Density } from "./types.ts";
import { findBuffer } from "./irc/buffers.ts";

let destroy: (() => void) | undefined;
let irc: FakeIrcd | undefined;
let manager: IrcManager | undefined;
afterEach(async () => {
  destroy?.();
  destroy = undefined;
  manager?.disconnectAll();
  manager = undefined;
  await irc?.stop();
  irc = undefined;
});

/** An App on one server whose *status holds 60 numbered Lines, more than any screen here shows. */
async function filledApp(size: { width: number; height: number }, density: Density = "auto") {
  const status = oneServer();
  for (let i = 1; i <= 60; i++) status.addAppNotice(`line ${i}`);
  const app = await renderApp({ off: "no log in this test" }, status, { display: { ...DEFAULT_APP_DISPLAY, density } }, size);
  destroy = app.destroy;
  return app;
}

/** How many Lines of the chat are on screen. */
function chatRows(screen: string): number {
  return screen.split("\n").filter((l) => /line \d+/.test(l)).length;
}

test("at 80x24 the headers, the input bar and the status bar lose their padding, and the chat shows 6 more Lines than at 30 rows", async () => {
  const short = chatRows(await (await filledApp({ width: 80, height: 24 })).screen());
  destroy?.();
  const tall = chatRows(await (await filledApp({ width: 80, height: 30 })).screen());
  // 6 rows fewer on screen, all 6 won back from the padding: 2 of the headers, 2 of the
  // input bar, 2 of the status bar.
  expect(short).toBe(tall - 6 + 6);
});

/** The row of the first screen line that holds `text`. */
function rowOf(screen: string, text: string | RegExp): number {
  const row = screen.split("\n").findIndex((l) => (typeof text === "string" ? l.includes(text) : text.test(l)));
  expect(row).toBeGreaterThanOrEqual(0);
  return row;
}

test("a resize from 40 to 24 rows drops the padding, and a resize back brings it back", async () => {
  const app = await filledApp({ width: 80, height: 40 });
  // Comfortable: a row of padding above each header and below the status bar.
  let s = await app.screen();
  expect(rowOf(s, "CHATS")).toBe(1);
  expect(rowOf(s, "nick: goose")).toBe(38);

  await app.resize(80, 24);
  s = await app.screen();
  expect(rowOf(s, "CHATS")).toBe(0);
  expect(rowOf(s, "nick: goose")).toBe(23);

  await app.resize(80, 40);
  s = await app.screen();
  expect(rowOf(s, "CHATS")).toBe(1);
  expect(rowOf(s, "nick: goose")).toBe(38);
});

/** An App on #a of fakeircd, with you and `users` in it and 60 numbered Lines from al. */
async function channelApp(users: string[], size: { width: number; height: number }) {
  irc = await FakeIrcd.start({ network: "alpha" });
  irc.setUsers("#a", users);
  manager = new IrcManager();
  manager.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#a"], autoConnect: false });
  await manager.connectServer("alpha");
  await until(() => (findBuffer(manager!.getSnapshot().servers[0], "#a")?.users.length ?? 0) === users.length + 1);
  for (let i = 1; i <= 60; i++) irc.sendRaw(`:al!a@h PRIVMSG #a :line ${i}`);
  await until(() => findBuffer(manager!.getSnapshot().servers[0], "#a")?.messages.some((m) => m.text === "line 60") ?? false);
  await act(async () => manager!.setActive("alpha", "#a"));
  const app = await renderApp({ off: "no log in this test" }, manager, {}, size);
  destroy = app.destroy;
  return app;
}

test("the three headers have the same height, with and without padding", async () => {
  const app = await channelApp(["al", "bo"], { width: 100, height: 40 });

  /** The header text rows, and the first row under each header: the sidebar's server, the first Line, the first user. */
  const layout = (s: string) => ({
    headers: [rowOf(s, "CHATS"), rowOf(s, /#a .*USERS/), rowOf(s, "USERS (3)")],
    firstRows: [rowOf(s, / alpha /), rowOf(s, /line \d+/), rowOf(s, / al +$/)],
  });

  expect(layout(await app.screenUntil((s) => s.includes("USERS (3)")))).toEqual({ headers: [1, 1, 1], firstRows: [3, 3, 3] });
  await app.resize(100, 24);
  expect(layout(await app.screen())).toEqual({ headers: [0, 0, 0], firstRows: [1, 1, 1] });
});

test("\"density\": \"compact\" drops the padding on a tall screen, and \"comfortable\" keeps it on a short one", async () => {
  let s = await (await filledApp({ width: 80, height: 50 }, "compact")).screen();
  expect(rowOf(s, "CHATS")).toBe(0);
  expect(rowOf(s, "nick: goose")).toBe(49);
  destroy?.();

  s = await (await filledApp({ width: 80, height: 24 }, "comfortable")).screen();
  expect(rowOf(s, "CHATS")).toBe(1);
  expect(rowOf(s, "nick: goose")).toBe(22);
});

test("on a short screen the input bar is one row, and the Tab list and the command hint keep their place", async () => {
  const app = await channelApp(["al", "alan", "bo"], { width: 100, height: 40 });
  await app.screenUntil((s) => s.includes("USERS (4)"));
  await act(async () => app.mockInput.typeText("a"));
  await act(async () => app.mockInput.pressKey("TAB"));
  /** The rows of the Tab list's bottom border, the prompt and the status bar. */
  const rows = (s: string) => ({ listEnd: rowOf(s, "╰"), prompt: rowOf(s, "alpha/#a ❯ a"), status: rowOf(s, "nick: goose") });

  // Comfortable: an empty row above the prompt (the list covers it) and below it.
  expect(rows(await app.screen())).toEqual({ listEnd: 34, prompt: 35, status: 38 });
  await app.resize(100, 24);
  expect(rows(await app.screen())).toEqual({ listEnd: 21, prompt: 22, status: 23 });

  // The hint of a command is on the prompt row, right after what you typed.
  await app.escape();
  await act(async () => app.mockInput.pressBackspace());
  await act(async () => app.mockInput.typeText("/join "));
  expect(rowOf(await app.screen(), /alpha\/#a ❯ \/join +<#channel>/)).toBe(22);
  await app.resize(100, 40);
  expect(rowOf(await app.screen(), /alpha\/#a ❯ \/join +<#channel>/)).toBe(35);
});

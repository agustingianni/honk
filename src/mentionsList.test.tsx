/**
 * The Mentions list in the omnibox (#707): its keys and /mentions, filtering, Enter on
 * a Mention (its live Buffer, or the Context view) and on a DM, and Esc back to the list.
 */
import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { join } from "node:path";
import { FakeIrcd } from "../dev/fakeircd/server.ts";
import { until } from "../dev/fakeircd/testing.ts";
import { IrcManager } from "./irc/manager.ts";
import { DEFAULT_LOG_SETTINGS, type Log, openLog } from "./log/log.ts";
import { clickText, renderApp } from "./testApp.tsx";
import { tempDir } from "./testTempDir.ts";
import { findBuffer } from "./irc/buffers.ts";
import { at } from "./testFixtures.ts";

let irc: FakeIrcd | undefined;
let manager: IrcManager | undefined;
let log: Log | undefined;
let destroy: (() => void) | undefined;

afterEach(async () => {
  destroy?.();
  manager?.disconnectAll();
  log?.close();
  await irc?.stop();
  irc = manager = log = destroy = undefined;
});

/**
 * honk on fakeircd in #honk and #rust, with #honk on screen. alice names you in #rust
 * and dave writes to you, both unread. `seed` writes to the Log first.
 */
async function start(seed?: (log: Log) => void) {
  const path = join(tempDir("mentions-list"), "logs.db");
  log = openLog(path, DEFAULT_LOG_SETTINGS).log!;
  seed?.(log);
  irc = await FakeIrcd.start();
  const m = new IrcManager({ log });
  manager = m;
  m.addServer({
    id: "net",
    name: "net",
    host: "127.0.0.1",
    port: irc.port,
    tls: false,
    nick: "goose",
    channels: ["#honk", "#rust"],
    autoConnect: false,
  });
  await m.connectServer("net");
  const buffer = (name: string) => findBuffer(m.getSnapshot().servers[0], name);
  await until(() => buffer("#rust")?.messages.some((x) => x.kind === "join") === true);
  m.setActive("net", "#honk");
  irc.say("alice", "#rust", "goose: did the fix land?");
  irc.say("dave", "goose", "are you around?");
  await until(() => buffer("#rust")?.unread === 1 && buffer("dave")?.unread === 1);
  const app = await renderApp(log, m);
  destroy = app.destroy;
  return { app, m };
}

/** The screen row that holds `text`. */
const rowOf = (screen: string, text: string) => screen.split("\n").find((row) => row.includes(text)) ?? "";

test("Alt+M lists the unread Mentions and DMs; Enter shows a Mention in its Buffer; Esc goes back to the list", async () => {
  const { app, m } = await start();
  await act(async () => app.mockInput.pressKey("m", { meta: true }));
  let screen = await app.screen();
  expect(screen).toContain("Mentions (2 unread)");
  expect(screen).toContain("#rust  alice: goose: did the fix land?");
  expect(screen).toContain("dave  (1) are you around?");

  // Typing filters the rows.
  await act(async () => app.mockInput.typeText("rust ali"));
  screen = await app.screen();
  expect(screen).toContain("#rust  alice: goose: did the fix land?");
  expect(screen).not.toContain("are you around?");

  await act(async () => app.mockInput.pressEnter());
  screen = await app.screen();
  expect(m.getSnapshot().active).toEqual(at("net", "#rust"));
  expect(screen).not.toContain("Mentions (");
  expect(screen).not.toContain("from the log");

  // Esc: the list again, read once more, with that row still selected.
  await app.escape();
  screen = await app.screen();
  expect(screen).toContain("Mentions (");
  expect(rowOf(screen, "did the fix land?")).toContain("▎");
});

test("Enter on a DM row opens the DM", async () => {
  const { app, m } = await start();
  await act(async () => app.mockInput.pressKey("m", { meta: true }));
  await act(async () => app.mockInput.typeText("dave"));
  await act(async () => app.mockInput.pressEnter());
  expect(m.getSnapshot().active).toEqual(at("net", "dave"));
  expect(await app.screen()).not.toContain("Mentions (");
});

test("/mentions and Ctrl+X M open the list too", async () => {
  const { app } = await start();
  await act(async () => app.mockInput.typeText("/mentions"));
  await act(async () => app.mockInput.pressEnter());
  expect(await app.screen()).toContain("Mentions (2 unread)");
  await app.escape();
  expect(await app.screen()).not.toContain("Mentions (");
  await act(async () => app.mockInput.pressKey("x", { ctrl: true }));
  await act(async () => app.mockInput.pressKey("m"));
  expect(await app.screen()).toContain("Mentions (2 unread)");
});

test("Enter on a Mention only the Log has shows the Context view; Esc goes back to the list", async () => {
  const { app } = await start((l) => {
    l.add("net", { name: "#old", kind: "channel" }, {
      kind: "message", nick: "carol", text: "goose: thanks for the review", time: Date.now() - 86_400_000, timeFromServer: true, mention: true,
    });
    l.flush();
  });
  await act(async () => app.mockInput.pressKey("m", { meta: true }));
  let screen = await app.screen();
  expect(screen).toContain("read");
  expect(screen).toContain("#old  carol: goose: thanks for the review");
  await act(async () => app.mockInput.typeText("thanks"));
  await act(async () => app.mockInput.pressEnter());
  screen = await app.screen();
  expect(screen).toContain("#old on FakeNet, from the log");
  expect(screen).toContain("Esc: back to the mentions");
  await app.escape();
  screen = await app.screen();
  expect(screen).toContain("Mentions (");
  expect(rowOf(screen, "thanks for the review")).toContain("▎");
});

test("a click on Esc: back to the mentions goes back too, for a phone with no Esc key", async () => {
  const { app } = await start((l) => {
    l.add("net", { name: "#old", kind: "channel" }, {
      kind: "message", nick: "carol", text: "goose: thanks for the review", time: Date.now() - 86_400_000, timeFromServer: true, mention: true,
    });
    l.flush();
  });
  await act(async () => app.mockInput.pressKey("m", { meta: true }));
  await act(async () => app.mockInput.typeText("thanks"));
  await act(async () => app.mockInput.pressEnter());
  await app.screenUntil((s) => s.includes("Esc: back to the mentions"));
  await clickText(app, "Esc: back to the mentions");
  await app.screenUntil((s) => s.includes("Mentions (") && !s.includes("from the log"));
});

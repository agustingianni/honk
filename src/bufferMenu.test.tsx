import { afterEach, expect, onTestFinished, test } from "bun:test";
import { type MouseButton, MouseButtons } from "@opentui/core/testing";
import { act } from "react";
import { FakeIrcd } from "../dev/fakeircd/server.ts";
import { until } from "../dev/fakeircd/testing.ts";
import { IrcManager } from "./irc/manager.ts";
import { cellOf } from "./testFixtures.ts";
import { renderApp } from "./testApp.tsx";
import { DOUBLE_CLICK_MS, stopClickClock } from "./ui/Clickable.tsx";
import { findBuffer } from "./irc/buffers.ts";

/** A right-click on a sidebar row, or on a channel name in a message, opens its actions (#497). */

let irc: FakeIrcd;
let manager: IrcManager;
let destroy: (() => void) | undefined;

afterEach(async () => {
  destroy?.();
  destroy = undefined;
  manager?.disconnectAll();
  await irc?.stop();
});

const snapshot = () => manager.getSnapshot();
const alpha = () => snapshot().servers[0]!;

/** honk as "goose" in #rust and #go on "alpha", reading #rust, with the App on screen. */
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
    channels: ["#rust", "#go"],
    autoConnect: false,
  });
  await manager.connectServer("alpha");
  await until(() => findBuffer(alpha(), "#rust")?.users.length === 2 && findBuffer(alpha(), "#go") !== undefined);
  await act(async () => manager.setActive("alpha", "#rust"));
  const app = await renderApp({ off: "no log in this test" }, manager);
  destroy = app.destroy;
  return app;
}

type App = Awaited<ReturnType<typeof inRust>>;

/** Clicks the cell `at` with `button`, and returns the screen after. */
async function clickAt(app: App, at: { x: number; y: number }, button: MouseButton): Promise<string> {
  await act(() => app.mockMouse.click(at.x, at.y, button));
  return app.screen();
}

/** Clicks the first `text` on screen (the sidebar's, for a buffer name) once it shows. */
async function click(app: App, text: string, button: MouseButton = MouseButtons.LEFT): Promise<string> {
  const screen = await app.screenUntil((s) => s.includes(text));
  return clickAt(app, cellOf(screen.split("\n"), text), button);
}

/** Clicks `word` in the chat line that shows `line`, not in the sidebar beside it. */
async function clickInLine(app: App, line: string, word: string, button: MouseButton): Promise<string> {
  const rows = (await app.screenUntil((s) => s.includes(line))).split("\n");
  const y = rows.findIndex((r) => r.includes(line));
  return clickAt(app, { x: rows[y]!.indexOf(word, rows[y]!.indexOf(line)) + 1, y }, button);
}

/** Types `text` in the omnibox and presses Enter. */
async function typeAndEnter(app: App, text: string): Promise<void> {
  await act(async () => app.mockInput.typeText(text));
  await act(async () => app.mockInput.pressEnter());
}

test("a right-click on a channel row offers that channel's actions, and #rust stays on screen", async () => {
  const app = await inRust();
  const screen = await click(app, "#go", MouseButtons.RIGHT);
  expect(screen).toContain("Actions for #go");
  expect(screen).toContain("Set Topic...");
  expect(screen).toContain("Ban List");
  expect(screen).toContain("Close #go");
  expect(snapshot().active).toEqual({ serverId: "alpha", buffer: "#rust" });
});

test("Set Topic... on #go, while #rust is on screen, sends TOPIC for #go", async () => {
  const app = await inRust();
  await click(app, "#go", MouseButtons.RIGHT);
  await click(app, "Set Topic...");
  const topic = irc.waitFor((l) => l.command === "TOPIC");
  await typeAndEnter(app, "gophers welcome");
  expect((await topic).params).toEqual(["#go", "gophers welcome"]);
});

test("Ban List on #go runs there, not in #rust", async () => {
  const app = await inRust();
  await click(app, "#go", MouseButtons.RIGHT);
  const mode = irc.waitFor((l) => l.command === "MODE" && l.params[1] === "+b");
  await click(app, "Ban List");
  expect((await mode).params[0]).toBe("#go");
});

test("a right-click on a server row offers that server's actions", async () => {
  const app = await inRust();
  const screen = await click(app, "alpha", MouseButtons.RIGHT);
  expect(screen).toContain("Actions for alpha");
  expect(screen).toContain("Reconnect alpha");
  expect(screen).toContain("List Channels on alpha");
  expect(screen).toContain("Join a Channel...");
  expect(screen).toContain("Disconnect alpha");
  expect(snapshot().active).toEqual({ serverId: "alpha", buffer: "#rust" });
});

test("a right-click on a channel name in a message offers Join when you are not in it, and its rows when you are", async () => {
  const app = await inRust();
  irc.say("alice", "#rust", "try #elixir or #go");
  let screen = await clickInLine(app, "try #elixir", "#elixir", MouseButtons.RIGHT);
  expect(screen).toContain("Join #elixir");
  expect(screen).not.toContain("Ban List");
  const join = irc.waitFor((l) => l.command === "JOIN" && l.params[0] === "#elixir");
  await click(app, "Join #elixir");
  await join;
  // A join you start shows the channel: go back to the message.
  await until(() => snapshot().active?.buffer === "#elixir");
  await act(async () => manager.setActive("alpha", "#rust"));

  screen = await clickInLine(app, "try #elixir", "#go", MouseButtons.RIGHT);
  expect(screen).toContain("Actions for #go");
  expect(screen).toContain("Ban List");
});

test("a left-click on a channel name in a message still goes to it", async () => {
  const app = await inRust();
  irc.say("alice", "#rust", "see #go for that");
  await clickInLine(app, "see #go", "#go", MouseButtons.LEFT);
  await until(() => snapshot().active?.buffer === "#go");
});

test("the > list takes the channel's rows from the same place: it offers Channel: Ban List", async () => {
  const app = await inRust();
  await act(async () => app.mockInput.pressKey("o", { ctrl: true }));
  await act(async () => app.mockInput.typeText(">ban"));
  expect(await app.screenUntil((s) => s.includes("Channel: Ban List"))).toContain("Channel: Ban List");
});

// A click outside the omnibox, with any button, closes it and does nothing else.

const OPEN = "Jump to buffer";

/** Where the sidebar shows `text`. Look before the omnibox opens: it lists the buffers too. */
async function sidebarCell(app: App, text: string): Promise<{ x: number; y: number }> {
  return cellOf((await app.screenUntil((s) => s.includes(text))).split("\n"), text);
}

/** Opens the omnibox with Ctrl+O, and waits `wait` ms: until then a click on the backdrop does nothing. */
async function openOmnibox(app: App, wait = DOUBLE_CLICK_MS + 50): Promise<string[]> {
  await act(async () => app.mockInput.pressKey("o", { ctrl: true }));
  await act(async () => {
    await Bun.sleep(wait);
  });
  return (await app.screenUntil((s) => s.includes(OPEN))).split("\n");
}

test("a click on the sidebar closes the omnibox, and does not switch to the row under it", async () => {
  const app = await inRust();
  const go = await sidebarCell(app, "#go");
  await openOmnibox(app);

  expect(await clickAt(app, go, MouseButtons.LEFT)).not.toContain(OPEN);
  expect(snapshot().active).toEqual({ serverId: "alpha", buffer: "#rust" });
});

test("a right-click on the sidebar closes the omnibox, and opens no menu for the row under it", async () => {
  const app = await inRust();
  const go = await sidebarCell(app, "#go");
  await openOmnibox(app);

  const screen = await clickAt(app, go, MouseButtons.RIGHT);
  expect(screen).not.toContain(OPEN);
  expect(screen).not.toContain("Actions for #go");
});

test("a press outside the omnibox, dragged into it and let go there, leaves it open", async () => {
  const app = await inRust();
  const go = await sidebarCell(app, "#go");
  const inside = cellOf(await openOmnibox(app), OPEN);

  await act(() => app.mockMouse.drag(go.x, go.y, inside.x, inside.y));
  expect(await app.screen()).toContain(OPEN);
});

test("a click in the omnibox, but not on a row, leaves it open", async () => {
  const app = await inRust();
  const inside = cellOf(await openOmnibox(app), OPEN);

  expect(await clickAt(app, inside, MouseButtons.LEFT)).toContain(OPEN);
});

test("a click right after the omnibox opens leaves it open: the second half of a double-click", async () => {
  const app = await inRust();
  const go = await sidebarCell(app, "#go");
  // Right after, also when the renders in between take longer than DOUBLE_CLICK_MS.
  onTestFinished(stopClickClock());
  await openOmnibox(app, 0);

  expect(await clickAt(app, go, MouseButtons.LEFT)).toContain(OPEN);
});

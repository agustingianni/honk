/**
 * A paste of more than "pasteConfirmLines" lines (5 by default) asks first, with the
 * number of messages it goes out as.
 */
import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { FakeIrcd } from "../dev/fakeircd/server.ts";
import { until } from "../dev/fakeircd/testing.ts";
import { IrcManager } from "./irc/manager.ts";
import { DEFAULT_APP_DISPLAY } from "./settings.ts";
import { clickText, renderApp } from "./testApp.tsx";
import { findBuffer } from "./irc/buffers.ts";

let irc: FakeIrcd;
let manager: IrcManager;
let destroy: (() => void) | undefined;

afterEach(async () => {
  destroy?.();
  destroy = undefined;
  manager?.disconnectAll();
  await irc?.stop();
});

/** fakeircd with max-lines=15, honk connected and in #honk, and the App on screen. */
async function connected(pasteConfirmLines = DEFAULT_APP_DISPLAY.pasteConfirmLines) {
  irc = await FakeIrcd.start();
  irc.multiline = { maxBytes: 4096, maxLines: 15 };
  manager = new IrcManager({ protocol: { batchPauseMs: 50 } });
  manager.addServer({ id: "fake", name: "fake", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#honk"], autoConnect: false });
  await manager.connectServer("fake");
  const honk = () => findBuffer(manager.getSnapshot().servers[0], "#honk");
  await until(() => Boolean(honk()));
  await act(async () => manager.setActive("fake", "#honk"));
  const app = await renderApp({ off: "no log in this test" }, manager, { display: { ...DEFAULT_APP_DISPLAY, pasteConfirmLines } }, { width: 120, height: 30 });
  destroy = app.destroy;
  await app.screen();
  const mine = () => honk()!.messages.filter((m) => m.from === "goose" && m.kind === "message");
  return { app, mine };
}

test("pasteConfirmLines 0 never asks", async () => {
  const { app, mine } = await connected(0);
  const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
  await act(async () => app.mockInput.pasteBracketedText(lines.join("\n")));
  expect(await app.screen()).not.toContain("Paste 20 lines");
  await until(() => mine().length === 2 && mine().every((m) => m.msgid !== undefined));
});

test("a 20-line paste asks first, as 2 messages on a server with max-lines=15; Enter sends it", async () => {
  const { app, mine } = await connected();
  const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
  await act(async () => app.mockInput.pasteBracketedText(lines.join("\n")));
  const screen = await app.screen();
  expect(screen).toContain("Paste 20 lines to #honk?");
  expect(screen).toContain("It goes out as 2 messages. Everyone in #honk will see it.");
  expect(irc.received.some((l) => l.raw.includes("PRIVMSG"))).toBe(false);

  await act(async () => app.mockInput.pressEnter());
  await until(() => mine().length === 2 && mine().every((m) => m.msgid !== undefined));
  expect(mine().map((m) => m.text.split("\n").length)).toEqual([15, 5]);
});

test("Ctrl+C drops a paste that asks, as Esc does: nothing goes out, and honk does not quit", async () => {
  const { app } = await connected();
  await act(async () => app.mockInput.typeText("see: "));
  const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
  await act(async () => app.mockInput.pasteBracketedText(lines.join("\n")));
  expect(await app.screen()).toContain("Paste 20 lines to #honk?");

  await act(async () => app.mockInput.pressKey("c", { ctrl: true }));
  const screen = await app.screen();
  expect(screen).not.toContain("Paste 20 lines");
  expect(screen).toContain("see:");
  expect(app.renderer.isDestroyed).toBe(false);
  expect(irc.received.some((l) => l.raw.includes("PRIVMSG"))).toBe(false);
});

test("Esc drops a paste that asks, and Ctrl+Y brings it back to ask again", async () => {
  const { app, mine } = await connected();
  await act(async () => app.mockInput.typeText("see: "));
  const lines = Array.from({ length: 7 }, (_, i) => `line ${i + 1}`);
  await act(async () => app.mockInput.pasteBracketedText(lines.join("\n")));
  expect(await app.screen()).toContain("Paste 7 lines to #honk?");

  await act(async () => app.mockInput.pressEscape());
  await app.screenUntil((s) => !s.includes("Paste 7 lines") && s.includes("see:"));

  await act(async () => app.mockInput.pressKey("y", { ctrl: true }));
  await app.screenUntil((s) => s.includes("Paste 7 lines to #honk?"));
  await act(async () => app.mockInput.pressEnter());
  await until(() => mine().length === 1 && mine()[0]!.msgid !== undefined);
  expect(mine()[0]!.text).toBe(["see: line 1", ...lines.slice(1)].join("\n"));
});

test("Esc does not keep a paste with a password: Ctrl+Y then pastes nothing", async () => {
  const { app } = await connected();
  await act(async () => app.mockInput.typeText("old words"));
  await act(async () => app.mockInput.pressKey("u", { ctrl: true }));
  const lines = ["/oper goose hunter2", ...Array.from({ length: 6 }, (_, i) => `line ${i + 1}`)];
  await act(async () => app.mockInput.pasteBracketedText(lines.join("\n")));
  expect(await app.screen()).toContain("Paste 7 lines to #honk?");
  await act(async () => app.mockInput.pressEscape());
  await app.screenUntil((s) => !s.includes("Paste 7 lines"));

  await act(async () => app.mockInput.pressKey("y", { ctrl: true }));
  const screen = await app.screen();
  expect(screen).not.toContain("Paste 7 lines");
  expect(screen).not.toContain("old words");
  expect(screen).not.toContain("hunter2");
});

// A phone keyboard has no Esc key: Send and Cancel also take a click.
test("a click on Cancel drops a paste that asks, and a click on Send sends it", async () => {
  const { app, mine } = await connected();
  const lines = Array.from({ length: 7 }, (_, i) => `line ${i + 1}`);
  await act(async () => app.mockInput.pasteBracketedText(lines.join("\n")));
  await app.screenUntil((s) => s.includes("Paste 7 lines to #honk?"));
  await clickText(app, "Esc Cancel");
  await app.screenUntil((s) => !s.includes("Paste 7 lines"));
  expect(irc.received.some((l) => l.raw.includes("PRIVMSG"))).toBe(false);

  await act(async () => app.mockInput.pressKey("y", { ctrl: true }));
  await app.screenUntil((s) => s.includes("Paste 7 lines to #honk?"));
  await clickText(app, "Send 7 lines");
  await until(() => mine().length === 1 && mine()[0]!.msgid !== undefined);
  expect(mine()[0]!.text).toBe(lines.join("\n"));
});

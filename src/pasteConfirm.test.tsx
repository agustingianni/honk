/**
 * A paste of more than "pasteConfirmLines" lines (5 by default) asks first, with the
 * number of messages it goes out as.
 */
import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { FakeIrcd } from "../dev/fakeircd/server.ts";
import { until } from "../dev/fakeircd/testing.ts";
import { IrcManager } from "./irc/manager.ts";
import { inputLine, renderApp } from "./testApp.tsx";

let irc: FakeIrcd;
let manager: IrcManager;
let destroy: (() => void) | undefined;

afterEach(async () => {
  destroy?.();
  destroy = undefined;
  manager?.disconnectAll();
  await irc?.stop();
});

test("a 20-line paste asks first, as 2 messages on a server with max-lines=15; Enter sends it", async () => {
  irc = await FakeIrcd.start();
  irc.multiline = { maxBytes: 4096, maxLines: 15 };
  manager = new IrcManager({ protocol: { batchPauseMs: 50 } });
  manager.addServer({ id: "fake", name: "fake", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#honk"], autoConnect: false });
  await manager.connectServer("fake");
  const honk = () => manager.getSnapshot().servers[0]?.buffers["#honk"];
  await until(() => Boolean(honk()));
  await act(async () => manager.setActive("fake", "#honk"));
  const app = await renderApp({ off: "no log in this test" }, manager, {}, { width: 120, height: 30 });
  destroy = app.destroy;
  await app.screen();

  const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
  await act(async () => app.mockInput.pasteBracketedText(lines.join("\n")));
  expect(inputLine(await app.screen())).toContain("Paste 20 lines as 2 messages? Enter: yes, Esc: no. First: line 1");
  expect(irc.received.some((l) => l.raw.includes("PRIVMSG"))).toBe(false);

  await act(async () => app.mockInput.pressEnter());
  const mine = () => honk()!.messages.filter((m) => m.from === "goose" && m.kind === "message");
  await until(() => mine().length === 2 && mine().every((m) => m.msgid !== undefined));
  expect(mine().map((m) => m.text.split("\n").length)).toEqual([15, 5]);
});

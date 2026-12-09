import { afterEach, expect, test } from "bun:test";
import { MouseButtons } from "@opentui/core/testing";
import { act } from "react";
import { FakeIrcd } from "../dev/fakeircd/server.ts";
import { until } from "../dev/fakeircd/testing.ts";
import { IrcManager } from "./irc/manager.ts";
import { renderApp } from "./testApp.tsx";
import { findBuffer } from "./irc/buffers.ts";

/** An invite to you joins with one action: a click on its channel, or its omnibox row (#373). */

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
const joins = () => irc.received.filter((l) => l.command === "JOIN").map((l) => l.params[0]);

/** honk as "goose" in #rust on "alpha", reading #rust, after alice invited it to #secret. */
async function invited() {
  irc = await FakeIrcd.start({ network: "alpha" });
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
  await until(() => findBuffer(alpha(), "#rust") !== undefined);
  await act(async () => manager.setActive("alpha", "#rust"));
  const app = await renderApp({ off: "no log in this test" }, manager);
  destroy = app.destroy;
  irc.sendRaw(":alice!a@h INVITE $NICK #secret");
  await app.screenUntil((s) => s.includes("invited you to #secret"));
  return app;
}

type App = Awaited<ReturnType<typeof invited>>;

/** Opens the > list with `query` typed, and returns the screen once it shows `wait`. */
async function actions(app: App, query: string, wait: string): Promise<string> {
  await act(async () => app.mockInput.pressKey("o", { ctrl: true }));
  await act(async () => app.mockInput.typeText(`>${query}`));
  return app.screenUntil((s) => s.includes(wait));
}

test("a click on the channel in the invite line joins it", async () => {
  const app = await invited();
  const rows = (await app.screen()).split("\n");
  const y = rows.findIndex((r) => r.includes("invited you to #secret"));
  const x = rows[y]!.indexOf("#secret", rows[y]!.indexOf("invited you"));
  const join = irc.waitFor((l) => l.command === "JOIN" && l.params[0] === "#secret");
  await act(() => app.mockMouse.click(x + 1, y, MouseButtons.LEFT));
  await join;
});

test("the > list offers the invite first, and Enter joins it", async () => {
  const app = await invited();
  const screen = await actions(app, "", "Channel: Join #secret");
  expect(screen).toContain("invited by alice");
  expect(joins()).toEqual(["#rust"]);
  const join = irc.waitFor((l) => l.command === "JOIN" && l.params[0] === "#secret");
  await act(async () => app.mockInput.pressEnter());
  await join;
  await until(() => findBuffer(alpha(), "#secret") !== undefined);
  expect(await actions(app, "join", "Join a Channel")).not.toContain("Join #secret");
});

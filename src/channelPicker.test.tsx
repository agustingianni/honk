import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { FakeIrcd } from "../dev/fakeircd/server.ts";
import { until } from "../dev/fakeircd/testing.ts";
import { IrcManager } from "./irc/manager.ts";
import { renderApp } from "./testApp.tsx";

let irc: FakeIrcd;
let manager: IrcManager;
let destroy: (() => void) | undefined;

afterEach(async () => {
  destroy?.();
  manager?.disconnectAll();
  await irc?.stop();
});

/** honk connected to a FakeIrcd on server "alpha", rendered. Returns the screen as text after each step. */
async function picker() {
  irc = await FakeIrcd.start({ network: "alpha" });
  irc.setTopic("##rust", "Rust language");
  irc.setUsers("##rust", ["alice", "bob", "carol", "dave", "erin"]);
  irc.setTopic("#debian-rust", "Debian Rust packaging");
  irc.setTopic("#python", "Python, and some rust bindings");
  manager = new IrcManager();
  manager.addServer({
    id: "alpha",
    name: "alpha",
    host: "127.0.0.1",
    port: irc.port,
    tls: false,
    nick: "goose",
    channels: [],
    autoConnect: false,
  });
  await manager.connectServer("alpha");
  await until(() => manager.getSnapshot().servers[0]?.status === "connected");
  const app = await renderApp({ off: "no log in this test" }, manager);
  destroy = () => void app.destroy();
  /** Renders until `check` passes on the screen, while the IRC side catches up. */
  const screenUntil = async (check: (s: string) => boolean) => {
    let last = "";
    for (let i = 0; i < 100; i++) {
      last = await app.screen();
      if (check(last)) return last;
      await act(async () => {
        await Bun.sleep(20);
      });
    }
    throw new Error(`screen never matched; last:\n${last}`);
  };
  const lists = () => irc.received.filter((l) => l.command === "LIST");
  return { ...app, screenUntil, lists };
}

test("Alt+L lists the server's channels; typing narrows them; Enter joins", async () => {
  const p = await picker();
  await act(async () => p.mockInput.pressKey("l", { meta: true }));
  let s = await p.screenUntil((x) => x.includes("Channels on alpha   3"));
  expect(s).toContain("updated just now");
  expect(s).toMatch(/##rust.*Rust language.*5/);
  await act(async () => p.mockInput.typeText("rust"));
  s = await p.screen();
  expect(s.indexOf("##rust")).toBeLessThan(s.indexOf("#debian-rust"));
  expect(s.indexOf("#debian-rust")).toBeLessThan(s.indexOf("#python"));
  await act(async () => p.mockInput.pressEnter());
  await until(() => manager.getSnapshot().active?.buffer === "##rust");
  expect(irc.channelList()["##rust"]).toContain("goose");
});

test("/list with words opens the picker with them typed", async () => {
  const p = await picker();
  await act(async () => p.mockInput.typeText("/list python"));
  await act(async () => p.mockInput.pressEnter());
  const s = await p.screenUntil((x) => x.includes("Channels on alpha"));
  expect(s).toContain("#python");
  expect(s).not.toContain("#debian-rust");
});

test("a fresh list is not asked for again; Ctrl+R asks", async () => {
  const p = await picker();
  await act(async () => p.mockInput.pressKey("l", { meta: true }));
  await p.screenUntil((x) => x.includes("updated just now"));
  // Alt+L is ESC then "l": escape() waits, so the two keys do not run together.
  await p.escape();
  await act(async () => p.mockInput.pressKey("l", { meta: true }));
  await p.screenUntil((x) => x.includes("Channels on alpha"));
  expect(p.lists()).toHaveLength(1);
  await act(async () => p.mockInput.pressKey("r", { ctrl: true }));
  await until(() => p.lists().length === 2);
});

test("a refusal shows the server's words under the header", async () => {
  const p = await picker();
  irc.failList("notice");
  await act(async () => p.mockInput.pressKey("l", { meta: true }));
  const s = await p.screenUntil((x) => x.includes("wait 1m0s"));
  expect(s).toContain("Channels on alpha");
});

test("Ctrl+S includes channels with 1 or 2 users, with LIST >0", async () => {
  const p = await picker();
  await act(async () => p.mockInput.pressKey("l", { meta: true }));
  await p.screenUntil((x) => x.includes("updated just now"));
  await act(async () => p.mockInput.pressKey("s", { ctrl: true }));
  await until(() => p.lists().length === 2);
  expect(p.lists()[1]?.params).toEqual([">0"]);
  await p.screenUntil((x) => x.includes("+ small ones"));
});

test("Enter on a channel you are in goes to its Buffer, with no second JOIN", async () => {
  const p = await picker();
  manager.handleInput("/join #python");
  await until(() => manager.getSnapshot().active?.buffer === "#python");
  manager.setActive("alpha", "*status");
  const joins = () => irc.received.filter((l) => l.command === "JOIN").length;
  expect(joins()).toBe(1);
  await act(async () => p.mockInput.typeText("/list python"));
  await act(async () => p.mockInput.pressEnter());
  await p.screenUntil((x) => x.includes("Channels on alpha   3"));
  await act(async () => p.mockInput.pressEnter());
  await until(() => manager.getSnapshot().active?.buffer === "#python");
  expect(joins()).toBe(1);
});

test("Alt+L does nothing while the omnibox is open", async () => {
  const p = await picker();
  await act(async () => p.mockInput.pressKey("k", { ctrl: true }));
  await act(async () => p.mockInput.pressKey("l", { meta: true }));
  await p.screen();
  expect(p.lists()).toHaveLength(0);
});

test("on a server that is not connected, the picker says so", async () => {
  const p = await picker();
  manager.disconnectServer("alpha");
  await until(() => manager.getSnapshot().servers[0]?.status !== "connected");
  await act(async () => p.mockInput.pressKey("l", { meta: true }));
  await p.screenUntil((x) => x.includes("Not connected to alpha. Type /connect to reconnect."));
  expect(p.lists()).toHaveLength(0);
});

test("the omnibox action opens the picker", async () => {
  const p = await picker();
  await act(async () => p.mockInput.pressKey("k", { ctrl: true }));
  await act(async () => p.mockInput.typeText(">list chan"));
  await p.screenUntil((x) => x.includes("Server: List Channels on alpha"));
  await act(async () => p.mockInput.pressEnter());
  await p.screenUntil((x) => x.includes("Channels on alpha   3"));
});

test("a list of 5,000 channels loads, and the search finds one of them", async () => {
  const p = await picker();
  irc.addChannels(5000);
  await act(async () => p.mockInput.pressKey("l", { meta: true }));
  await p.screenUntil((x) => x.includes("Channels on alpha   5,003"));
  await act(async () => p.mockInput.typeText("chan4321"));
  const s = await p.screenUntil((x) => x.includes("#chan4321"));
  expect(s).toContain("Topic of #chan4321");
});

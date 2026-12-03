import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import type { IrcManager } from "../irc/manager.ts";
import { renderApp, welcome } from "../testApp.tsx";
import { applyGlyphs, ASCII_GLYPHS, UNICODE_GLYPHS } from "./glyphs.ts";
import { leader, logoLines, nickProblem, otherServerLine } from "./Welcome.tsx";

let irc: FakeIrcd | undefined;
let manager: IrcManager | undefined;
let destroy: (() => void) | undefined;

afterEach(async () => {
  destroy?.();
  destroy = undefined;
  manager?.disconnectAll();
  await irc?.stop();
  irc = undefined;
});

/** The welcome screen in an App of `size`, 100x30 unless given. */
async function start(size?: { width: number; height: number }) {
  manager = welcome();
  const app = await renderApp({ off: "no log in this test" }, manager, {}, size);
  destroy = () => void app.destroy();
  const press = (key: "up" | "down") => act(async () => app.mockInput.pressArrow(key));
  const type = (text: string) => act(async () => app.mockInput.typeText(text));
  /** Sets the nick (unless undefined), then types `host` under another server and presses Enter. */
  const connectAs = async (nick: string | undefined, host: string) => {
    if (nick !== undefined) {
      await act(async () => app.mockInput.pressTab());
      for (let i = 0; i < 40; i++) await act(async () => app.mockInput.pressBackspace());
      await type(nick);
      await act(async () => app.mockInput.pressTab());
    }
    await press("down");
    await press("down");
    await type(host);
    await act(async () => app.mockInput.pressEnter());
  };
  // The welcome screen measures its frame on the first frame and adds the logo on the
  // next, so a screen is read after two.
  const screen = async () => {
    await app.screen();
    return app.screen();
  };
  return { ...app, screen, press, type, connectAs };
}

test("the logo is 38 cells wide and 6 rows, a shade per row", () => {
  expect(logoLines(UNICODE_GLYPHS.logoShades)).toEqual([
    "██                            ██",
    "██                            ██    ██",
    "▓▓▓▓▓▓      ▓▓▓▓    ▓▓▓▓▓▓    ▓▓  ▓▓",
    "▓▓    ▓▓  ▓▓    ▓▓  ▓▓    ▓▓  ▓▓▓▓",
    "▒▒    ▒▒  ▒▒    ▒▒  ▒▒    ▒▒  ▒▒  ▒▒",
    "░░    ░░    ░░░░    ░░    ░░  ░░    ░░",
  ]);
  expect(logoLines(ASCII_GLYPHS.logoShades)[5]).toBe("##    ##    ####    ##    ##  ##    ##");
});

test("dots lead each label to the same column", () => {
  expect(leader("nick", 24)).toBe("nick .................. ");
  expect(leader("Libera.Chat", 24)).toBe("Libera.Chat ........... ");
  expect(leader("Libera.Chat", 24)).toHaveLength(24);
});

test("a nick has no spaces and starts with a letter or a special character", () => {
  expect(nickProblem("goose")).toBeUndefined();
  expect(nickProblem("[away]_2")).toBeUndefined();
  expect(nickProblem("")?.hint).toBe("type a nick");
  expect(nickProblem("goose x")?.hint).toBe("invalid nick");
  expect(nickProblem("2goose")?.hint).toBe("invalid nick");
  expect(nickProblem("-goose")?.hint).toBe("invalid nick");
});

test("another server takes the words /connect takes, and the nick unless you typed one", () => {
  expect(otherServerLine("irc.example.org:6697 #chan", "goose")).toEqual({ line: "/connect irc.example.org:6697 #chan goose", addsNick: true });
  expect(otherServerLine(" irc.example.org  alex ", "goose")).toEqual({ line: "/connect irc.example.org alex", addsNick: false });
  expect(otherServerLine("", "goose")).toEqual({ error: "type a host, such as irc.example.org" });
  expect(otherServerLine("-x irc.example.org", "goose")).toEqual({ error: "Unknown option -x." });
});

test("the welcome screen takes the window: logo, frame and list, no sidebar or status bar", async () => {
  const app = await start();
  const s = await app.screen();
  expect(s).toContain("▓▓▓▓▓▓      ▓▓▓▓");
  expect(s).toContain("[ honk dev ]");
  expect(s).toMatch(/nick \.+ \S+ +\[tab\] change/);
  expect(s).toContain("Libera.Chat ........... open source projects");
  expect(s).toContain("OFTC .................. Debian, Tor, and others");
  expect(s).toContain("another server ........ type a host");
  expect(s).toContain("try the demo .......... made-up people, no network");
  expect(s).not.toContain("local");
  expect(s).not.toContain("*status");
  expect(s).not.toContain("Message or /help");
});

test("Tab edits the nick; a bad nick says why and does not connect", async () => {
  const app = await start();
  await act(async () => app.mockInput.pressTab());
  await act(async () => app.mockInput.typeText(" x"));
  let s = await app.screen();
  expect(s).toContain("invalid nick");
  expect(s).toContain("A nick has no spaces");
  await act(async () => app.mockInput.pressTab());
  await act(async () => app.mockInput.pressEnter());
  s = await app.screen();
  // Enter went back to the nick, and no server was added.
  expect(manager!.getSnapshot().servers).toEqual([]);
  expect(s).toContain("invalid nick");
});

test("Up and Down wrap around; Enter on try the demo runs /demo", async () => {
  const app = await start();
  await app.press("up");
  await act(async () => app.mockInput.pressEnter());
  const s = await app.screen();
  expect(s).not.toContain("[ honk dev ]");
  expect(manager!.getSnapshot().servers.length).toBeGreaterThan(1);
});

test("a bad host under another server shows the error under the frame", async () => {
  const app = await start();
  await app.press("down");
  await app.press("down");
  await act(async () => app.mockInput.typeText("-x"));
  await act(async () => app.mockInput.pressEnter());
  expect(await app.screen()).toContain("Unknown option -x.");
});

test("another server connects with the nick, and its channel list opens after the login", async () => {
  irc = await FakeIrcd.start({ network: "Wargames" });
  irc.setTopic("#honk", "talk about honk");
  const app = await start();
  await app.connectAs("alex", `-notls 127.0.0.1 ${irc.port}`);
  // The header shows while the list still loads, so wait for the channel too.
  const s = await app.screenUntil((x) => x.includes("Channels on Wargames") && x.includes("#honk"));
  expect(s).not.toContain("[ honk dev ]");
  const server = manager!.getSnapshot().servers.find((x) => x.id === "127.0.0.1");
  expect(server?.nick).toBe("alex");
});

test("a /connect typed as a command does not open the channel list", async () => {
  irc = await FakeIrcd.start({ network: "Wargames" });
  const app = await start();
  manager!.handleInput(`/connect -notls 127.0.0.1 ${irc.port}`);
  await until(() => manager!.getSnapshot().servers[0]?.status === "connected");
  expect(await app.screen()).not.toContain("Channels on");
});

test("with ASCII glyphs, the logo draws # and the frame + - |", async () => {
  applyGlyphs(true);
  try {
    const s = await (await start()).screen();
    expect(s).toContain("######      ####    ######");
    expect(s).toMatch(/\+-+\[ honk dev \]-+\+/);
    expect(s).toContain("| > Libera.Chat");
    expect(s.match(/[^\x00-\x7f]/g)).toBeNull();
  } finally {
    applyGlyphs(false);
  }
});

test("it fits 80x24; with less room the logo goes and the frame stays", async () => {
  let s = await (await start({ width: 80, height: 24 })).screen();
  expect(s).toContain("▓▓▓▓▓▓      ▓▓▓▓");
  expect(s).toContain("try the demo");
  expect(s).toContain("[ ^C ]");
  destroy?.();
  s = await (await start({ width: 80, height: 18 })).screen();
  expect(s).not.toContain("▓▓");
  expect(s).toContain("[ honk dev ]");
  expect(s).toContain("try the demo");
});

test("after /close of the last server, the welcome screen comes back", async () => {
  irc = await FakeIrcd.start({ network: "Wargames" });
  const app = await start();
  manager!.handleInput(`/connect -notls 127.0.0.1 ${irc.port}`);
  await until(() => manager!.getSnapshot().servers[0]?.status === "connected");
  expect(await app.screen()).not.toContain("[ honk dev ]");
  manager!.handleInput("/close");
  expect(await app.screenUntil((x) => x.includes("[ honk dev ]"))).toContain("another server");
});

test("/help on the welcome screen shows its last lines, and the frame stays on an 80x24 screen", async () => {
  const app = await start({ width: 80, height: 24 });
  await act(async () => app.mockInput.typeText("/"));
  await act(async () => app.mockInput.typeText("help"));
  await act(async () => app.mockInput.pressEnter());
  const s = await app.screen();
  expect(s).toContain("[ honk dev ]");
  expect(s).toContain("try the demo");
  expect(s).toContain("[ ^C ]");
});

test("a /command pasted outside a field opens the omnibox with it", async () => {
  const app = await start();
  await act(async () => app.mockInput.pasteBracketedText("/connect irc.example.org #chan"));
  expect(await app.screen()).toContain("/connect irc.example.org #chan");
  expect(manager!.getSnapshot().servers).toEqual([]);
});

test("the error under the frame goes once you type in the field", async () => {
  const app = await start();
  await app.press("down");
  await app.press("down");
  await act(async () => app.mockInput.typeText("-x"));
  await act(async () => app.mockInput.pressEnter());
  expect(await app.screen()).toContain("Unknown option -x.");
  await act(async () => app.mockInput.pressBackspace());
  expect(await app.screen()).not.toContain("Unknown option");
});

test("a nick typed with another server counts, even when the nick row is invalid", async () => {
  irc = await FakeIrcd.start({ network: "Wargames" });
  const app = await start();
  await act(async () => app.mockInput.pressTab());
  await app.type(" x");
  await act(async () => app.mockInput.pressTab());
  await app.connectAs(undefined, `-notls 127.0.0.1 ${irc.port} alex`);
  await until(() => manager!.getSnapshot().servers[0]?.status === "connected");
  expect(manager!.getSnapshot().servers[0]?.nick).toBe("alex");
});

test("after /close, the welcome screen shows the nick you chose there", async () => {
  irc = await FakeIrcd.start({ network: "Wargames" });
  const app = await start();
  await app.connectAs("alex", `-notls 127.0.0.1 ${irc.port}`);
  await until(() => manager!.getSnapshot().servers[0]?.status === "connected");
  await app.escape();
  manager!.handleInput("/close");
  const s = await app.screenUntil((x) => x.includes("[ honk dev ]"));
  expect(s).toMatch(/nick \.+ alex /);
});

test("a long notice wraps under the frame and is not cut", async () => {
  const app = await start();
  const path = "/home/someone/.local/share/honk/a-long-folder-name/logs.db";
  await act(async () => manager!.addAppNotice(`honk keeps a log of your chats in ${path}.`));
  const s = (await app.screen()).replace(/\s+/g, "");
  expect(s).toContain(`honkkeepsalogofyourchatsin${path}.`);
  expect(s).toContain("[honkdev]");
});

test("notices whose long words wrap onto extra rows leave no room for the logo, so the frame is not cut", async () => {
  const app = await start({ width: 80, height: 32 });
  // 4 words of 31 letters: one word per row of 60 cells, so 4 rows, not the 3 their
  // length suggests.
  const notice = (c: string) => ["a", "b", "c", "d"].map((x) => (c + x).repeat(16).slice(0, 31)).join(" ");
  await act(async () => {
    manager!.addAppNotice(notice("x"));
    manager!.addAppNotice(notice("y"));
    manager!.addAppNotice(notice("z"));
  });
  const s = await app.screen();
  expect(s).toContain("[ honk dev ]");
  expect(s).toContain(notice("z").slice(-31));
  expect(s).not.toContain("▓▓");
  // One row more is enough for both.
  await app.resize(80, 33);
  const taller = await app.screen();
  expect(taller).toContain("▓▓");
  expect(taller).toContain("[ honk dev ]");
  expect(taller).toContain(notice("z").slice(-31));
});

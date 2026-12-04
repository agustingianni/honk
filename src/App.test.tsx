import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { join } from "node:path";
import { IrcManager } from "./irc/manager.ts";
import { STATUS_BUFFER } from "./irc/names.ts";
import { DEFAULT_LOG_SETTINGS, type Log, openLog } from "./log/log.ts";
import { oneServer, renderApp } from "./testApp.tsx";
import { DOUBLE_CLICK_MS } from "./ui/Clickable.tsx";
import type { LogSearch } from "./ui/logSearch.ts";
import { tempDir } from "./testTempDir.ts";

let log: Log;

beforeEach(() => {
  log = openLog(join(tempDir("app"), "logs.db"), DEFAULT_LOG_SETTINGS).log!;
});

afterEach(() => {
  log.close();
});

test("Ctrl+F searches the Log; Enter shows the Context view; Esc goes back, then out", async () => {
  // Start of today: all 80 Lines fall on today, so no day divider takes rows from the
  // Context view. None is more than an hour ahead, where the Log would move it to now.
  const T = new Date().setHours(0, 0, 0, 0);
  const rust = { name: "#rust", kind: "channel" } as const;
  // 60 Lines before the hit: more than the screen holds, and more than the view shows.
  for (let i = 0; i < 80; i++) {
    log.add("libera", rust, {
      kind: "message",
      nick: i === 60 ? "alice" : "bob",
      text: i === 60 ? "the borrow checker is happy" : `filler ${i}`,
      time: T + i * 1000,
      timeFromServer: true,
    });
  }
  log.flush();

  const app = await renderApp(log);
  try {
    expect(await app.screen()).toContain("[ honk dev ]");

    await act(async () => app.mockInput.pressKey("f", { ctrl: true }));
    expect(await app.screen()).toContain("from:alice  in:#rust  on:libera");

    await act(async () => app.mockInput.typeText("borrow"));
    let screen = await app.screen();
    expect(screen).toContain("#rust  alice: the borrow checker is happy");

    await act(async () => app.mockInput.pressEnter());
    screen = await app.screen();
    expect(screen).toContain("#rust on libera, from the log");
    expect(screen).toContain("filler 59");
    expect(screen).toContain("the borrow checker is happy");
    expect(screen).toContain("filler 61");
    expect(screen).not.toContain("[ honk dev ]");

    await app.escape();
    screen = await app.screen();
    expect(screen).toContain("#rust  alice: the borrow checker is happy");
    expect(screen).not.toContain("from the log");

    await app.escape();
    screen = await app.screen();
    expect(screen).toContain("[ honk dev ]");
    expect(screen).not.toContain("borrow");
  } finally {
    app.destroy();
  }
});

test("/search typed on the welcome screen opens search with its words", async () => {
  log.add("libera", { name: "#rust", kind: "channel" }, {
    kind: "message",
    nick: "alice",
    text: "lifetimes again",
    time: Date.now(),
    timeFromServer: true,
  });
  const app = await renderApp(log);
  try {
    // "/" opens the omnibox, and the rest goes into its input.
    await act(async () => app.mockInput.typeText("/"));
    await act(async () => app.mockInput.typeText("search lifetimes"));
    await act(async () => app.mockInput.pressEnter());
    expect(await app.screenUntil((s) => s.includes("alice: lifetimes again"))).toContain("alice: lifetimes again");
  } finally {
    app.destroy();
  }
});

test("with no Log, search mode says why", async () => {
  const app = await renderApp({ off: "logs.enabled is false in the config" });
  try {
    await act(async () => app.mockInput.pressKey("f", { ctrl: true }));
    await act(async () => app.mockInput.typeText("x"));
    expect(await app.screen()).toContain("Search is off: logs.enabled is false in the config");
  } finally {
    app.destroy();
  }
});

test("an IRC update while search is open does not read the Log again", async () => {
  let searches = 0;
  const counting: LogSearch = {
    search: (query) => {
      searches++;
      return log.search(query);
    },
    context: (id) => log.context(id),
  };
  const app = await renderApp(counting);
  try {
    await act(async () => app.mockInput.pressKey("f", { ctrl: true }));
    await act(async () => app.mockInput.typeText("lol"));
    await app.screen();
    const before = searches;
    await act(async () => app.manager.addAppNotice("something happened"));
    await app.screen();
    expect(searches).toBe(before);
  } finally {
    app.destroy();
  }
});

/**
 * A manager with a DM with alice open, whose Log holds `count` Lines from an hour ago:
 * "line 1" to "line <count>".
 */
function dmWithLog(count: number): IrcManager {
  const T = Date.now() - 3_600_000;
  for (let i = 1; i <= count; i++) {
    log.add("net", { name: "alice", kind: "dm" }, {
      kind: "message",
      nick: "alice",
      text: `line ${i}`,
      time: T + i * 1000,
      timeFromServer: true,
    });
  }
  log.flush();
  const manager = new IrcManager({ log });
  manager.addServer({ id: "net", host: "127.0.0.1", nick: "goose", autoConnect: false });
  manager.openDm("net", "alice");
  return manager;
}

test("Enter on a hit in an open Buffer shows that Buffer at the hit; Esc goes back to the results (#119)", async () => {
  const manager = dmWithLog(300);
  const app = await renderApp(log, manager);
  try {
    expect(await app.screen()).toContain("line 300");
    await act(async () => app.mockInput.pressKey("f", { ctrl: true }));
    await act(async () => app.mockInput.typeText("50"));
    expect(await app.screen()).toContain("alice: line 50");

    await act(async () => app.mockInput.pressEnter());
    let screen = await app.screen();
    // The real Buffer, not the Context view: 100 older Lines came from the Log.
    expect(screen).not.toContain("from the log");
    expect(screen).toContain("line 50");
    expect(screen).not.toContain("line 300");
    expect(manager.getSnapshot().active).toEqual({ serverId: "net", buffer: "alice" });

    await app.escape();
    screen = await app.screen();
    expect(screen).toContain("alice: line 50");

    // Esc closes the results, and Enter jumps again.
    await act(async () => app.mockInput.pressEnter());
    expect(await app.screen()).not.toContain("line 300");
    // Sending a line ends the jump: Esc no longer opens the results.
    await act(async () => app.mockInput.typeText("hi"));
    await act(async () => app.mockInput.pressEnter());
    await app.escape();
    expect(await app.screen()).not.toContain("alice: line 50");
  } finally {
    await app.destroy();
    manager.disconnectAll();
  }
});

test("going to another Buffer ends a jump: back in the Buffer, it is at the bottom and Esc does nothing (#119)", async () => {
  const manager = dmWithLog(300);
  const app = await renderApp(log, manager);
  try {
    await act(async () => app.mockInput.pressKey("f", { ctrl: true }));
    await act(async () => app.mockInput.typeText("50"));
    await act(async () => app.mockInput.pressEnter());
    expect(await app.screen()).not.toContain("line 300");

    await act(async () => manager.setActive("net", STATUS_BUFFER));
    await act(async () => manager.setActive("net", "alice"));
    expect(await app.screen()).toContain("line 300");
    await app.escape();
    expect(await app.screen()).not.toContain("alice: line 50");
  } finally {
    await app.destroy();
    manager.disconnectAll();
  }
});

test("scrolling to the top of a Buffer loads older Lines from the Log, and the view stays put", async () => {
  const manager = dmWithLog(300);

  const app = await renderApp(log, manager);
  // The test keys have no name for Page Up, so this is its escape sequence.
  const pageUp = () => app.mockInput.pressKey("\x1b[5~");
  const lines = (screen: string) => [...screen.matchAll(/line (\d+)/g)].map((m) => Number(m[1]));
  try {
    expect(lines(await app.screen())).toContain(300);
    // Up to the top of the 200 Lines loaded when the Buffer opened. Reaching it loads
    // the 100 older Lines above, and the Lines on screen stay where they were.
    const held = () => manager.getSnapshot().servers[0]!.buffers.alice!.messages.length;
    let screen = await app.screen();
    for (let i = 0; i < 40 && held() === 200; i++) {
      await act(pageUp);
      screen = await app.screen();
    }
    expect(held()).toBe(300);
    expect(lines(screen)).toContain(101);
    expect(lines(screen)).not.toContain(100);
    await act(pageUp);
    screen = await app.screen();
    expect(lines(screen)).toContain(100);
    for (let i = 0; i < 40 && !lines(screen).includes(1); i++) {
      await act(pageUp);
      screen = await app.screen();
    }
    expect(lines(screen)).toContain(1);
  } finally {
    await app.destroy();
    manager.disconnectAll();
  }
});

test.each(["page up", "wheel"])("%s in a Buffer that fits on the screen loads older Lines from the Log", async (how) => {
  const manager = dmWithLog(3);
  const app = await renderApp(log, manager);
  try {
    expect(await app.screen()).toContain("line 3");
    await act(async () => manager.handleInput("/clear"));
    // Not connected: honk answers with one line, and the Buffer fits on the screen.
    await act(async () => manager.handleInput("hello?"));
    expect(await app.screen()).not.toContain("line 3");
    // Over the chat pane: the sidebar is 44 columns wide.
    if (how === "wheel") await act(() => app.mockMouse.scroll(70, 10, "up"));
    else await act(() => app.mockInput.pressKey("\x1b[5~"));
    expect(await app.screen()).toContain("line 3");
  } finally {
    await app.destroy();
    manager.disconnectAll();
  }
});

test("the nick column keeps its width after a Context view opens and closes", async () => {
  const T = Date.now() - 3_600_000;
  const dm = { name: "alice", kind: "dm" } as const;
  log.add("net", dm, { kind: "message", nick: "fernando_cuts", text: "the type checker", time: T, timeFromServer: true });
  log.add("net", dm, { kind: "message", nick: "alice", text: "hi there", time: T + 1000, timeFromServer: true });
  // The hit is in a channel that is not open, so it shows in a Context view (#119).
  const old = { name: "#old", kind: "channel" } as const;
  log.add("net", old, { kind: "message", nick: "bob", text: "the borrow checker", time: T + 2000, timeFromServer: true });
  log.flush();
  const manager = new IrcManager({ log });
  manager.addServer({ id: "net", host: "127.0.0.1", nick: "goose", autoConnect: false });
  manager.openDm("net", "alice");

  const app = await renderApp(log, manager);
  // The nick column's bar on the line that holds `text`.
  const barOf = (screen: string, text: string) => {
    const line = screen.split("\n").find((l) => l.includes(text));
    expect(line).toBeDefined();
    return line!.indexOf("│", line!.indexOf(":"));
  };
  try {
    const wide = barOf(await app.screen(), "the type checker");
    // The long nick's Line leaves the Buffer; the column stays as wide.
    await act(async () => manager.handleInput("/clear"));
    await act(async () => manager.handleInput("hello?"));
    expect(barOf(await app.screen(), "Not connected")).toBe(wide);

    await act(async () => app.mockInput.pressKey("f", { ctrl: true }));
    await act(async () => app.mockInput.typeText("borrow"));
    await app.screen();
    await act(async () => app.mockInput.pressEnter());
    expect(await app.screen()).toContain("from the log");
    await app.escape();
    await app.screen();
    await app.escape();
    const screen = await app.screen();
    expect(screen).not.toContain("from the log");
    expect(barOf(screen, "Not connected")).toBe(wide);
  } finally {
    await app.destroy();
    manager.disconnectAll();
  }
});

test('a Context view from a server with "preview": "off" says previews are off, also when another server is on screen (#545)', async () => {
  const T = Date.now() - 3_600_000;
  // The hit is in a channel that is not open, so it shows in a Context view (#119).
  const old = { name: "#old", kind: "channel" } as const;
  log.add("hidden", old, { kind: "message", nick: "bob", text: "the borrow checker https://i.example.com/cat.png", time: T, timeFromServer: true });
  log.flush();
  const manager = new IrcManager({ log });
  manager.addServer({ id: "libera", host: "127.0.0.1", nick: "goose", autoConnect: false });
  manager.addServer({ id: "hidden", host: "127.0.0.2", nick: "goose", autoConnect: false, images: { preview: "off" } });
  manager.openDm("libera", "alice");

  const app = await renderApp(log, manager, { imageProtocol: "blocks" });
  try {
    await act(async () => app.mockInput.pressKey("f", { ctrl: true }));
    await act(async () => app.mockInput.typeText("borrow"));
    await app.screen();
    await act(async () => app.mockInput.pressEnter());
    const screen = await app.screen();
    expect(screen).toContain("from the log");
    expect(screen).toContain("previews are off for this server");
  } finally {
    await app.destroy();
    manager.disconnectAll();
  }
});

test("a click on a link opens it with the openLink of App (the linkCommand of the config)", async () => {
  const manager = oneServer();
  manager.addAppNotice("docs at https://honk.example/docs today");
  const opened: string[] = [];
  const app = await renderApp(log, manager, { openLink: (href) => opened.push(href) });
  try {
    const screen = (await app.screen()).split("\n");
    const y = screen.findIndex((line) => line.includes("docs at"));
    expect(y).toBeGreaterThanOrEqual(0);
    await act(() => app.mockMouse.click(screen[y]!.indexOf("https://") + 2, y));
    // A click waits for a possible second click before it opens the link.
    await Bun.sleep(DOUBLE_CLICK_MS + 50);
    expect(opened).toEqual(["https://honk.example/docs"]);
  } finally {
    app.destroy();
  }
});

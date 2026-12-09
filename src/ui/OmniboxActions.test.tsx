import { afterEach, expect, jest, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { parseColor, type CapturedLine } from "@opentui/core";
import { act } from "react";
import { addBuffer, findBuffer } from "../irc/buffers.ts";
import { STATUS_BUFFER } from "../irc/names.ts";
import { allThemes } from "../themes/index.ts";
import { buffer, server as testServer } from "../testFixtures.ts";
import type { ActiveBuffer, ServerState } from "../types.ts";
import { theme } from "../theme.ts";
import type { ComponentProps } from "react";
import { Omnibox, SEARCH_PAUSE_MS } from "./Omnibox.tsx";
import type { SearchQuery } from "../log/search.ts";

/** The omnibox's ">" actions, as they show for the buffer on screen. */

let destroy: (() => void) | undefined;
afterEach(() => {
  destroy?.();
  jest.useRealTimers();
});

/** A connected server "lab" with #rust, kicked or not. */
function lab(kicked: boolean): ServerState {
  const server = testServer("lab");
  for (const name of [STATUS_BUFFER, "#rust"]) addBuffer(server, buffer(name));
  findBuffer(server, "#rust")!.kicked = kicked;
  return server;
}

/** The omnibox's props, with #rust of "lab" on screen; onSetPinned and onMovePin add to `calls`. */
function omniboxProps(servers: ServerState[], pins: ActiveBuffer[], calls: string[]): ComponentProps<typeof Omnibox> {
  const themes = allThemes([]);
  const noop = () => {};
  return {
    servers,
    active: { serverId: "lab", buffer: "#rust" },
    pins,
    onSetPinned: (id, buf, pinned) => void calls.push(`${pinned ? "pin" : "unpin"} ${id} ${buf}`),
    onMovePin: (id, buf, delta) => void calls.push(`move ${id} ${buf} ${delta}`),
    recentKeys: [],
    width: 80,
    height: 30,
    onClose: noop,
    onSelectBuffer: noop,
    onOpenDm: noop,
    onRunCommand: noop,
    onRunCommandOn: noop,
    onToggleSidebar: noop,
    onToggleNicklist: noop,
    hideRead: false,
    onToggleHideRead: noop,
    themes,
    themeId: themes[0]!.id,
    onPreviewTheme: noop,
    onChooseTheme: noop,
    recentActions: {},
    onRequestChannels: noop,
    onJoinChannel: noop,
    onActionUsed: noop,
    onOpenSettings: () => calls.push("settings"),
    logSearch: { off: "not in this test" },
    onOpenHit: noop,
  };
}

/**
 * The omnibox after typing `query`, with #rust on screen, and these servers, pins, and
 * calls to onSetPinned and onMovePin (`calls`). `render` draws a frame and returns its
 * lines.
 */
async function openOmnibox(
  servers: ServerState[],
  query: string,
  pins: ActiveBuffer[] = [],
  calls: string[] = [],
  height = 30,
) {
  const { renderOnce, captureCharFrame, captureSpans, mockInput, mockMouse, renderer } = await testRender(
    <Omnibox {...omniboxProps(servers, pins, calls)} height={height} />,
    { width: 80, height },
  );
  destroy = () => act(() => renderer.destroy());
  await act(async () => mockInput.typeText(query));
  const render = async () => {
    await act(async () => {
      await renderOnce();
    });
    return captureCharFrame().split("\n");
  };
  return { render, captureCharFrame, captureSpans, mockInput, mockMouse };
}

/** The color of the span that shows `text` in `lines`. */
function fgOf(lines: CapturedLine[], text: string) {
  const span = lines.flatMap((l) => l.spans).find((sp) => sp.text.includes(text));
  if (!span) throw new Error(`"${text}" is not on screen`);
  return span.fg;
}

/**
 * The screen after typing `query` in the omnibox, with #rust on screen, and these
 * servers, pins, and calls to onSetPinned and onMovePin (`calls`). Fills `lines` with the
 * colored text on screen.
 */
async function actions(
  server: ServerState | ServerState[],
  query: string,
  pins: ActiveBuffer[] = [],
  calls: string[] = [],
  lines: CapturedLine[] = [],
): Promise<string> {
  const { render, captureCharFrame, captureSpans, mockInput } = await openOmnibox(
    Array.isArray(server) ? server : [server],
    query,
    pins,
    calls,
  );
  await render();
  lines.push(...captureSpans().lines);
  if (calls.length > 0) {
    // Run the selected row: the first one.
    calls.length = 0;
    await act(async () => mockInput.pressEnter());
  }
  return captureCharFrame();
}

test("a kicked channel offers Rejoin, not Set Topic", async () => {
  const screen = await actions(lab(true), ">channel");
  expect(screen).toContain("Channel: Rejoin #rust");
  expect(screen).not.toContain("Channel: Set Topic");
});

test("a channel you are in offers Set Topic, not Rejoin", async () => {
  const screen = await actions(lab(false), ">channel");
  expect(screen).toContain("Channel: Set Topic");
  expect(screen).not.toContain("Rejoin");
});

/** A connected server "beta" with #honk and the DM erin. */
function beta(): ServerState {
  const server = testServer("beta");
  for (const name of [STATUS_BUFFER, "#honk", "erin"]) addBuffer(server, buffer(name));
  return server;
}

test("with nothing typed, only the buffer on screen offers Pin", async () => {
  const screen = await actions([lab(false), beta()], ">");
  expect(screen).toContain("Sidebar: Pin #rust");
  expect(screen).not.toContain("Pin #honk");
});

test("Pin and Unpin act on a buffer of another server", async () => {
  const calls = ["run"];
  await actions([lab(false), beta()], ">pin erin", [], calls);
  expect(calls).toEqual(["pin beta erin"]);
  const unpin = ["run"];
  const screen = await actions([lab(false), beta()], ">unpin honk", [{ serverId: "beta", buffer: "#honk" }], unpin);
  expect(unpin).toEqual(["unpin beta #honk"]);
  expect(screen).not.toContain("Sidebar: Pin #honk");
});

test("a pinned buffer offers Move Pin Up and Down", async () => {
  const pins = [
    { serverId: "beta", buffer: "#honk" },
    { serverId: "lab", buffer: "#rust" },
  ];
  const screen = await actions([lab(false), beta()], ">move pin", pins);
  expect(screen).toContain("Sidebar: Move Pin Up");
  expect(screen).toContain("Sidebar: Move Pin Down");
  const calls = ["run"];
  await actions([lab(false), beta()], ">move pin up", pins, calls);
  expect(calls).toEqual(["move lab #rust -1"]);
  // Not pinned: nothing to move.
  expect(await actions([lab(false), beta()], ">move pin", [pins[0]!])).not.toContain("Move Pin");
});

test("App: Check for Updates runs /update", async () => {
  const ran: string[] = [];
  const { renderOnce, captureCharFrame, mockInput, renderer } = await testRender(
    <Omnibox {...omniboxProps([lab(false)], [], [])} onRunCommand={(c) => void ran.push(c)} />,
    { width: 80, height: 30 },
  );
  destroy = () => act(() => renderer.destroy());
  await act(async () => mockInput.typeText(">check for upd"));
  await act(async () => {
    await renderOnce();
  });
  expect(captureCharFrame()).toContain("App: Check for Updates");
  await act(async () => mockInput.pressEnter());
  expect(ran).toEqual(["/update"]);
});

test("picking /trust only fills the query: trusting a certificate takes a typed Enter", async () => {
  const ran: string[] = [];
  const { renderOnce, captureCharFrame, mockInput, renderer } = await testRender(
    <Omnibox {...omniboxProps([lab(false)], [], [])} onRunCommand={(c) => void ran.push(c)} />,
    { width: 80, height: 30 },
  );
  destroy = () => act(() => renderer.destroy());
  await act(async () => mockInput.typeText("/trust"));
  await act(async () => {
    await renderOnce();
  });
  await act(async () => mockInput.pressEnter());
  await act(async () => {
    await renderOnce();
  });
  expect(ran).toEqual([]);
  expect(captureCharFrame()).toContain("/trust ");
});

test("an alias such as /exit offers its command, not an unknown one", async () => {
  const s = await actions(lab(false), "/exit");
  expect(s).toContain("/quit");
  expect(s).not.toContain("unknown command");
});

test("#73: the selected row draws its label bright, the others in the text color", async () => {
  const lines: CapturedLine[] = [];
  await actions(lab(false), ">channel", [], [], lines);
  // "Channel" is a match, in orange: the rest of the label has the label's color.
  expect(fgOf(lines, "Join a").equals(parseColor(theme.fgBright))).toBe(true);
  expect(fgOf(lines, "Set Topic").equals(parseColor(theme.fgPrimary))).toBe(true);
});

test("#493: the row under the mouse draws its label bright", async () => {
  const { render, captureSpans, mockMouse } = await openOmnibox([lab(false)], ">channel");
  const y = (await render()).findIndex((l) => l.includes("Set Topic"));
  expect(y).toBeGreaterThanOrEqual(0);
  expect(fgOf(captureSpans().lines, "Set Topic").equals(parseColor(theme.fgPrimary))).toBe(true);
  await act(() => mockMouse.moveTo(10, y));
  await render();
  expect(fgOf(captureSpans().lines, "Set Topic").equals(parseColor(theme.fgBright))).toBe(true);
});

test("Join a Channel... on a server's row puts that server's + Join row first (#497)", async () => {
  const beta = testServer("beta");
  addBuffer(beta, buffer(STATUS_BUFFER));
  const menu = { kind: "buffer", serverId: "beta", buffer: STATUS_BUFFER } as const;
  const { renderOnce, captureCharFrame, mockInput, renderer } = await testRender(
    <Omnibox {...omniboxProps([lab(false), beta], [], [])} initialMenu={menu} />,
    { width: 80, height: 30 },
  );
  destroy = () => act(() => renderer.destroy());
  await act(async () => mockInput.typeText("join"));
  await act(async () => mockInput.pressEnter());
  await act(async () => mockInput.typeText("elixir"));
  await act(async () => {
    await renderOnce();
  });
  const joins = captureCharFrame()
    .split("\n")
    .filter((line) => line.includes("+ Join #elixir"));
  // beta first, though lab is the server on screen.
  expect(joins.map((line) => line.match(/\b(beta|lab)\b/)?.[1])).toEqual(["beta", "lab"]);
});

test("Set Topic... on a channel of another server runs the typed line on that server (#497)", async () => {
  const beta = testServer("beta");
  for (const name of [STATUS_BUFFER, "#go"]) addBuffer(beta, buffer(name));
  const ran: string[] = [];
  const { renderOnce, captureCharFrame, mockInput, renderer } = await testRender(
    <Omnibox
      {...omniboxProps([lab(false), beta], [], [])}
      initialMenu={{ kind: "buffer", serverId: "beta", buffer: "#go" }}
      onRunCommand={(line) => void ran.push(`on screen: ${line}`)}
      onRunCommandOn={(id, line, buf) => void ran.push(`${id} ${buf}: ${line}`)}
    />,
    { width: 80, height: 30 },
  );
  destroy = () => act(() => renderer.destroy());
  // Set Topic... is the first row.
  await act(async () => mockInput.pressEnter());
  await act(async () => mockInput.typeText("gophers"));
  await act(async () => {
    await renderOnce();
  });
  expect(captureCharFrame()).toContain("Run /topic #go gophers on beta");
  await act(async () => mockInput.pressEnter());
  expect(ran).toEqual(["beta #go: /topic #go gophers"]);
});

test("the > list's Join a Channel... puts the server on screen first again, after a server row's (#497)", async () => {
  const beta = testServer("beta");
  addBuffer(beta, buffer(STATUS_BUFFER));
  const menu = { kind: "buffer", serverId: "beta", buffer: STATUS_BUFFER } as const;
  const { renderOnce, captureCharFrame, mockInput, renderer } = await testRender(
    <Omnibox {...omniboxProps([lab(false), beta], [], [])} initialMenu={menu} />,
    { width: 80, height: 30 },
  );
  destroy = () => act(() => renderer.destroy());
  await act(async () => mockInput.typeText("join"));
  await act(async () => mockInput.pressEnter());
  // Back to the > list, and its own Join a Channel...
  await act(async () => mockInput.pressBackspace());
  await act(async () => mockInput.typeText(">join a channel"));
  await act(async () => mockInput.pressEnter());
  await act(async () => mockInput.typeText("elixir"));
  await act(async () => {
    await renderOnce();
  });
  const joins = captureCharFrame()
    .split("\n")
    .filter((line) => line.includes("+ Join #elixir"));
  expect(joins.map((line) => line.match(/\b(beta|lab)\b/)?.[1])).toEqual(["lab", "beta"]);
});

test("on a short screen, the slash command list scrolls inside the box, and the box ends above the last row", async () => {
  const { render, mockInput } = await openOmnibox([lab(false)], "/", [], [], 20);
  let lines = await render();
  const bottom = lines.findIndex((l) => l.includes("╰"));
  expect(bottom).toBeGreaterThan(0);
  expect(bottom).toBeLessThan(19);
  expect(lines.join("\n")).toMatch(/1 of \d+/);

  // Up from the first row goes to the last command, and the window follows it.
  await act(async () => mockInput.pressArrow("up"));
  lines = await render();
  const counter = lines.join("\n").match(/(\d+) of (\d+)/);
  expect(counter?.[1]).toBe(counter?.[2]);
});

/**
 * Search mode with a Log that records each search it runs, as its words or "from:<nick>".
 * Each search finds one Line, which says what was searched; `opened` gets each hit
 * opened, as "<id> <query>".
 */
async function openSearch(initialSearch: string) {
  const searched: string[] = [];
  const opened: string[] = [];
  const logSearch = {
    search: (q: SearchQuery) => {
      const text = q.from ? `from:${q.from}` : q.words.map((w) => w.text).join(" ");
      searched.push(text);
      const hit = { id: searched.length, time: 0, serverId: "lab", network: "lab", buffer: "#rust", kind: "message", nick: "bob" };
      return { hits: [{ ...hit, text: [{ text: `found ${text}`, hit: false }] }], more: false };
    },
    context: () => undefined,
  };
  const props = {
    ...omniboxProps([lab(false)], [], []),
    logSearch,
    initialSearch,
    onOpenHit: (id: number, query: string) => void opened.push(`${id} ${query}`),
  };
  const { renderer, mockInput } = await testRender(<Omnibox {...props} />, { width: 80, height: 30 });
  destroy = () => act(() => renderer.destroy());
  /** Types `text` a key at a time, `gapMs` apart, with time faked. */
  const type = async (text: string, gapMs: number) => {
    for (const key of text) {
      await act(async () => mockInput.typeText(key));
      await act(async () => jest.advanceTimersByTime(gapMs));
    }
  };
  return { searched, opened, mockInput, type };
}

test("search waits until typing pauses, so each half-typed nick doesn't read the whole Log", async () => {
  jest.useFakeTimers();
  const { searched, type } = await openSearch("");
  // A key every 100 ms: no pause yet.
  await type("from:ogra_", 100);
  expect(searched).toEqual([]);
  await act(async () => jest.advanceTimersByTime(SEARCH_PAUSE_MS));
  expect(searched).toEqual(["from:ogra_"]);
  // Typing more after a search waits again, too.
  await type(" grub", 100);
  expect(searched).toEqual(["from:ogra_"]);
});

test("a query emptied and typed again quickly doesn't search the old query again", async () => {
  jest.useFakeTimers();
  const { searched, mockInput, type } = await openSearch("grub");
  for (let i = 0; i < 4; i++) await act(async () => mockInput.pressBackspace());
  await type("x", 10);
  await act(async () => jest.advanceTimersByTime(SEARCH_PAUSE_MS));
  expect(searched).toEqual(["grub", "x"]);
});

test("Enter before typing pauses opens the first hit of the query as typed", async () => {
  jest.useFakeTimers();
  const { searched, opened, mockInput, type } = await openSearch("grub");
  await type("x", 10);
  await act(async () => mockInput.pressEnter());
  expect(searched).toEqual(["grub", "grubx"]);
  expect(opened).toEqual(["2 grubx"]);
});

test("search opened with a query shows its results at once", async () => {
  const { searched } = await openSearch("grub");
  expect(searched).toEqual(["grub"]);
});

/**
 * The Buffers opened after pressing `keys` in the omnibox on "lab" with *status, #rust
 * and #go, `extra` props on top. #rust is on screen, so the list ranks it last:
 * *status, #go, #rust. All the keys are pressed in one act, so React draws no frame
 * between them: as when a fast typist or a paste sends Down and Enter in one input
 * chunk (#593).
 */
async function pressInOneChunk(keys: ("down" | "up" | "enter")[], extra: Partial<ComponentProps<typeof Omnibox>> = {}) {
  const server = lab(false);
  addBuffer(server, buffer("#go"));
  const opened: string[] = [];
  const { renderOnce, mockInput, renderer } = await testRender(
    <Omnibox
      {...omniboxProps([server], [], [])}
      onSelectBuffer={(_id, name) => void opened.push(name)}
      {...extra}
    />,
    { width: 80, height: 30 },
  );
  destroy = () => act(() => renderer.destroy());
  await act(async () => {
    await renderOnce();
  });
  await act(async () => {
    for (const key of keys) {
      if (key === "enter") mockInput.pressEnter();
      else mockInput.pressArrow(key);
    }
  });
  return opened;
}

test("Enter right after Down, in one input chunk, opens the row Down moved to", async () => {
  expect(await pressInOneChunk(["down", "enter"])).toEqual(["#go"]);
});

test("Down, Down and Enter in one input chunk open the third row", async () => {
  expect(await pressInOneChunk(["down", "down", "enter"])).toEqual(["#rust"]);
});

test("in the theme list, Down and Enter in one input chunk keep the theme below the current one", async () => {
  const themes = allThemes([]);
  const chosen: string[] = [];
  await pressInOneChunk(["down", "enter"], {
    initialThemes: true,
    themeId: themes[0]!.id,
    onChooseTheme: (id) => void chosen.push(id),
  });
  expect(chosen).toEqual([themes[1]!.id]);
});

test("Up and Enter in one input chunk open the row above, wrapping to the last", async () => {
  expect(await pressInOneChunk(["up", "enter"])).toEqual(["#rust"]);
});

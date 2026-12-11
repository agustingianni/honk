import { afterEach, expect, test } from "bun:test";
import { parseColor } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { addBuffer, findBuffer } from "../irc/buffers.ts";
import { STATUS_BUFFER } from "../irc/names.ts";
import { at, buffer, server as testServer } from "../testFixtures.ts";
import type { ActiveBuffer, ConnectionStatus, ServerState } from "../types.ts";
import { pinnedLabel, serverLabel, Sidebar, sidebarWidth } from "./Sidebar.tsx";
import { serverColors, theme } from "../theme.ts";

/** A server "lab" with *status, #rust (3 unread) and erin. */
function lab(status: ConnectionStatus, host = "irc.lab"): ServerState {
  const server = testServer("lab", [], { status, config: { id: "lab", host, nick: "goose" } });
  for (const name of [STATUS_BUFFER, "#rust", "erin"]) addBuffer(server, buffer(name));
  findBuffer(server, "#rust")!.unread = 3;
  return server;
}

let destroy: (() => void) | undefined;
afterEach(() => destroy?.());

/**
 * The sidebar for `servers` (one, or several) with these `pins`, with the screen as
 * text, the mouse, and what was selected, closed or connected.
 */
async function render(
  servers: ServerState | ServerState[],
  pins: ActiveBuffer[] = [],
  width = 24,
  { hideRead = false, active = at("lab", STATUS_BUFFER) }: { hideRead?: boolean; active?: ActiveBuffer } = {},
) {
  const selected: string[] = [];
  const closed: string[] = [];
  const connected: string[] = [];
  /** "+#rust" for a pin, "-#rust" for an unpin. */
  const pinChanges: string[] = [];
  /** The rows right-clicked, as "lab #rust", to open their menu (#497). */
  const menus: string[] = [];
  let showAll = 0;
  const { renderOnce, captureCharFrame, captureSpans, mockMouse, renderer } = await testRender(
    <Sidebar
      width={width}
      servers={Array.isArray(servers) ? servers : [servers]}
      active={active}
      pins={pins}
      hideRead={hideRead}
      onSelect={(_id, buf) => void selected.push(buf)}
      onConnectServer={(id) => void connected.push(id)}
      onClose={(_id, buf) => void closed.push(buf)}
      onSetPinned={(_id, buf, pin) => void pinChanges.push(`${pin ? "+" : "-"}${buf}`)}
      onMenu={(id, buf) => void menus.push(`${id} ${buf}`)}
      onShowAll={() => void showAll++}
    />,
    { width, height: 16 },
  );
  destroy = () => act(() => renderer.destroy());
  const screen = async () => {
    await act(async () => {
      await renderOnce();
    });
    return captureCharFrame().split("\n");
  };
  /** The screen row that shows `name`. */
  const rowOf = async (name: string) => (await screen()).findIndex((l) => l.includes(name));
  /** Hovers the row that shows `name`, and returns where its close mark (or `mark`) is. */
  const markOf = async (name: string, mark = "×") => {
    const y = await rowOf(name);
    await act(() => mockMouse.moveTo(3, y));
    return { x: (await screen())[y]!.indexOf(mark), y };
  };
  /** The span that shows `text`: anywhere on screen, or in the row that shows `row`. */
  const spanOf = async (text: string, row?: string) => {
    // rowOf renders a frame; with no row, render one here.
    const y = row === undefined ? (await screen(), undefined) : await rowOf(row);
    const lines = captureSpans().lines;
    const span = (y === undefined ? lines.flatMap((l) => l.spans) : lines[y]?.spans ?? []).find((sp) => sp.text.includes(text));
    if (!span) throw new Error(`"${text}" is not on screen${row === undefined ? "" : ` in the row of "${row}"`}`);
    return span;
  };
  /** The color of the text `name` on screen. */
  const colorOf = async (name: string) => (await spanOf(name)).fg;
  /** The background of the text `text` in the row that shows `row`. */
  const bgOf = async (row: string, text: string) => (await spanOf(text, row)).bg;
  return { screen, rowOf, markOf, spanOf, colorOf, bgOf, mockMouse, renderer, selected, closed, connected, pinChanges, menus,
    /** How many times the hidden-Buffers footer was clicked. */
    get showAll() {
      return showAll;
    },
  };
}

test("a row under the mouse shows its close mark in place of the unread count", async () => {
  const s = await render(lab("connected"));
  const y = await s.rowOf("#rust");
  expect((await s.screen())[y]).toContain("3");
  await act(() => s.mockMouse.moveTo(3, y));
  const row = (await s.screen())[y]!;
  expect(row).toContain(" × ");
  expect(row).not.toContain("3");
});

test("#493: a channel with unread lines draws its name bright under the mouse", async () => {
  const s = await render(lab("connected"));
  expect((await s.colorOf("rust")).equals(parseColor(theme.fgPrimary))).toBe(true);
  const y = await s.rowOf("#rust");
  await act(() => s.mockMouse.moveTo(3, y));
  expect((await s.colorOf("rust")).equals(parseColor(theme.fgBright))).toBe(true);
});

test("a channel or DM under the mouse shows its pin mark before the close mark", async () => {
  const s = await render(lab("connected"));
  const y = await s.rowOf("#rust");
  await act(() => s.mockMouse.moveTo(3, y));
  expect((await s.screen())[y]).toEndWith(" ☆ × ");
});

test("a press on the pin mark pins the row and does not select or close it", async () => {
  const s = await render(lab("connected"));
  const { x, y } = await s.markOf("erin", "☆");
  await act(() => s.mockMouse.click(x, y));
  expect(s.pinChanges).toEqual(["+erin"]);
  expect(s.selected).toEqual([]);
  expect(s.closed).toEqual([]);
});

test("a pinned row under the mouse shows the pinned mark, and a press on it unpins the row", async () => {
  const s = await render([lab("connected"), oftc()], [at("lab", "#rust")]);
  const { x, y } = await s.markOf("#rust lab", "★");
  expect((await s.screen())[y]).toEndWith(" ★ ");
  await act(() => s.mockMouse.click(x, y));
  expect(s.pinChanges).toEqual(["-#rust"]);
  expect(s.selected).toEqual([]);
});

test("*status has no pin mark", async () => {
  const s = await render(lab("disconnected"));
  const y = await s.rowOf("*status");
  await act(() => s.mockMouse.moveTo(3, y));
  const row = (await s.screen())[y]!;
  expect(row).toContain("×");
  expect(row).not.toContain("☆");
});

test("a press on the close mark closes the row and does not select it", async () => {
  const s = await render(lab("connected"));
  const { x, y } = await s.markOf("erin");
  await act(() => s.mockMouse.click(x, y));
  expect(s.closed).toEqual(["erin"]);
  expect(s.selected).toEqual([]);
});

test("a middle click on a row closes it; a left click selects it", async () => {
  const s = await render(lab("connected"));
  const y = await s.rowOf("#rust");
  await act(() => s.mockMouse.click(3, y, 1));
  expect(s.closed).toEqual(["#rust"]);
  await act(() => s.mockMouse.click(3, y));
  expect(s.selected).toEqual(["#rust"]);
});

test("the *status of a connected server has no close mark, and a middle click does nothing", async () => {
  const s = await render(lab("connected"));
  const y = await s.rowOf(STATUS_BUFFER);
  await act(() => s.mockMouse.moveTo(3, y));
  expect((await s.screen())[y]).not.toContain("×");
  await act(() => s.mockMouse.click(3, y, 1));
  expect(s.closed).toEqual([]);
});

test("the *status of a disconnected server has a close mark", async () => {
  const s = await render(lab("disconnected"));
  const { x, y } = await s.markOf(STATUS_BUFFER);
  expect(x).toBeGreaterThan(0);
  await act(() => s.mockMouse.click(x, y));
  expect(s.closed).toEqual([STATUS_BUFFER]);
});

test("a click on the header of a server honk stopped retrying opens its *status and connects it", async () => {
  const s = await render([lab("error"), oftc("connected")]);
  const y = await s.rowOf("lab");
  await act(() => s.mockMouse.click(3, y));
  expect(s.selected).toEqual([STATUS_BUFFER]);
  expect(s.connected).toEqual(["lab"]);
});

test("a click on the header of a connected server opens its *status and does not connect it", async () => {
  const s = await render(lab("connected"));
  const y = await s.rowOf("lab");
  await act(() => s.mockMouse.click(3, y));
  expect(s.selected).toEqual([STATUS_BUFFER]);
  expect(s.connected).toEqual([]);
});

test("under the mouse, a server header that a click reconnects shows the reconnect mark", async () => {
  const s = await render([lab("error"), oftc("connected")]);
  const labY = await s.rowOf("lab");
  await act(() => s.mockMouse.moveTo(3, labY));
  expect((await s.screen())[labY]!.trim()).toMatch(/^lab +\u21bb$/);
  const oftcY = await s.rowOf("oftc");
  await act(() => s.mockMouse.moveTo(3, oftcY));
  expect((await s.screen())[oftcY]!.trim()).toMatch(/^oftc +\u25cf$/);
  // The mouse left lab: its status shows again.
  expect((await s.screen())[labY]!.trim()).toMatch(/^lab +\u2298$/);
});

test("a middle click on a server header does nothing", async () => {
  const s = await render(lab("connected"));
  const y = await s.rowOf("lab");
  await act(() => s.mockMouse.click(3, y, 1));
  expect(s.selected).toEqual([]);
  expect(s.closed).toEqual([]);
});

test("a double-click on a close mark closes one row, not the row that moves under it", async () => {
  const s = await render(lab("connected"));
  const { x, y } = await s.markOf("erin");
  await act(() => s.mockMouse.doubleClick(x, y));
  expect(s.closed).toEqual(["erin"]);
});

test("a press on one close mark and a release on another row closes nothing", async () => {
  const s = await render(lab("connected"));
  const { x, y } = await s.markOf("#rust");
  await act(() => s.mockMouse.pressDown(x, y));
  await act(() => s.mockMouse.release(x, y + 1));
  expect(s.closed).toEqual([]);
});

test("a click on a close mark with Shift held closes nothing", async () => {
  const s = await render(lab("connected"));
  const { x, y } = await s.markOf("#rust");
  await act(() => s.mockMouse.click(x, y, 0, { modifiers: { shift: true } }));
  expect(s.closed).toEqual([]);
});

test("a right-click on a row opens its menu, and does not select it (#497)", async () => {
  const s = await render(lab("connected"));
  await act(async () => s.mockMouse.click(3, await s.rowOf("#rust"), 2));
  expect(s.menus).toEqual(["lab #rust"]);
  expect(s.selected).toEqual([]);
});

test("a right-click on a server header opens the server's menu, and does not connect it", async () => {
  const s = await render(lab("error"));
  await act(async () => s.mockMouse.click(3, await s.rowOf("lab"), 2));
  expect(s.menus).toEqual(["lab *status"]);
  expect(s.connected).toEqual([]);
  expect(s.selected).toEqual([]);
});

test("a right-click on a pinned row opens its menu", async () => {
  const s = await render(lab("connected"), [at("lab", "erin")]);
  await act(async () => s.mockMouse.click(3, await s.rowOf("erin"), 2));
  expect(s.menus).toEqual(["lab erin"]);
});

test("a right-click on a close mark closes nothing", async () => {
  const s = await render(lab("connected"));
  const { x, y } = await s.markOf("#rust");
  await act(() => s.mockMouse.click(x, y, 2));
  expect(s.closed).toEqual([]);
});

test("the click that focuses the terminal window closes nothing", async () => {
  const s = await render(lab("connected"));
  const { x, y } = await s.markOf("#rust");
  s.renderer.emit("focus");
  await act(() => s.mockMouse.click(x, y));
  expect(s.closed).toEqual([]);
});

test("a kicked channel's name is muted, a channel you are in is not", async () => {
  const muted = parseColor(theme.fgMuted);
  const server = lab("connected");
  findBuffer(server, "#rust")!.unread = 0;
  const joined = await render(server);
  expect((await joined.colorOf("rust")).equals(muted)).toBe(false);
  destroy?.();
  findBuffer(server, "#rust")!.kicked = true;
  const kicked = await render(server);
  expect((await kicked.colorOf("rust")).equals(muted)).toBe(true);
});

test("the sigil before a name is muted, the name is not", async () => {
  const muted = parseColor(theme.fgMuted);
  const s = await render(lab("connected"));
  expect((await s.colorOf("#")).equals(muted)).toBe(true);
  expect((await s.colorOf("rust")).equals(muted)).toBe(false);
});

test("a DM shows its nick after a blank, with no @ to read as op status", async () => {
  const s = await render(lab("connected"));
  const rows = await s.screen();
  const erin = rows[await s.rowOf("erin")]!;
  expect(erin).not.toContain("@");
  // The nick starts in the column where #rust's name starts, after its "#".
  expect(erin.indexOf("erin")).toBe(rows[await s.rowOf("#rust")]!.indexOf("rust"));
  // The blank is the DM's sigil: the name's own span starts at the nick.
  expect((await s.spanOf("erin")).text).toBe("erin");
});

test("the active DM draws only its nick bold, not the blank before it", async () => {
  const s = await render(lab("connected"), [], 24, { active: at("lab", "erin") });
  expect((await s.spanOf("erin")).text).toBe("erin");
});

test("a channel that mentions you shows its count filled; a DM's count is not filled", async () => {
  const server = lab("connected");
  findBuffer(server, "#rust")!.hasMention = true;
  // Every line of a DM is a mention, so its count is not filled.
  findBuffer(server, "erin")!.hasMention = true;
  findBuffer(server, "erin")!.unread = 2;
  // A mention with no unread line, as a kick of you leaves.
  findBuffer(server, STATUS_BUFFER)!.hasMention = true;
  const s = await render(server);
  const rows = await s.screen();
  const red = parseColor(theme.red);
  expect(rows[await s.rowOf("#rust")]).toContain(" 3 ");
  expect((await s.bgOf("#rust", " 3 ")).equals(red)).toBe(true);
  expect(rows[await s.rowOf(STATUS_BUFFER)]).toContain(" ! ");
  expect((await s.bgOf(STATUS_BUFFER, " ! ")).equals(red)).toBe(true);
  expect(rows[await s.rowOf("erin")]).toContain(" 2 ");
  expect((await s.bgOf("erin", " 2 ")).equals(red)).toBe(false);
  // The filled badge says it, so the channel's name keeps its unread color; a DM's stays red.
  expect((await s.colorOf("rust")).equals(red)).toBe(false);
  expect((await s.colorOf("erin")).equals(red)).toBe(true);
});

test("a filled count and a plain one keep their digits in the same column", async () => {
  const server = lab("connected");
  findBuffer(server, "#rust")!.hasMention = true;
  findBuffer(server, "erin")!.unread = 7;
  const s = await render(server);
  const rows = await s.screen();
  const rust = rows[await s.rowOf("#rust")]!;
  const erin = rows[await s.rowOf("erin")]!;
  expect(rust.lastIndexOf("3")).toBe(erin.lastIndexOf("7"));
});

/** A second server "oftc" with *status and #rust. */
function oftc(status: ConnectionStatus = "connected"): ServerState {
  const server = testServer("oftc", [], { status });
  for (const name of [STATUS_BUFFER, "#rust"]) addBuffer(server, buffer(name));
  return server;
}

test("pinned buffers show in a Pinned section above the servers, in pin order, and leave their group", async () => {
  const s = await render([lab("connected"), oftc()], [
    at("oftc", "#rust"),
    at("lab", "erin"),
  ]);
  const rows = (await s.screen()).map((r) => r.trim()).filter(Boolean);
  expect(rows.slice(0, 5)).toEqual([
    "CHATS",
    expect.stringMatching(/^Pinned +\u2605$/),
    "#rust oftc",
    "erin lab",
    expect.stringMatching(/^lab +\u25cf$/),
  ]);
  // lab keeps *status and #rust; oftc keeps only its *status.
  expect(rows.slice(5)).toEqual(["▎ *status", expect.stringMatching(/^#rust +3$/), expect.stringMatching(/^oftc +\u25cf$/), "*status"]);
});

test("with no pins there is no Pinned section", async () => {
  const s = await render([lab("connected"), oftc()]);
  expect((await s.screen()).join("\n")).not.toContain("Pinned");
});

test("with one server a pinned row shows only its name", async () => {
  const s = await render(lab("connected"), [at("lab", "erin"), at("lab", "#rust")]);
  const rows = (await s.screen()).map((r) => r.trim());
  expect(rows).toContain("erin");
  expect(rows.some((r) => r.startsWith("erin "))).toBe(false);
});

test("the server after a pinned name is muted, the name is not", async () => {
  const muted = parseColor(theme.fgMuted);
  const s = await render([lab("connected"), oftc()], [at("oftc", "#rust")]);
  expect((await s.colorOf("oftc")).equals(muted)).toBe(true);
  expect((await s.colorOf("rust")).equals(muted)).toBe(false);
});

test("a pin of a server that is not connected is muted, in its place", async () => {
  const muted = parseColor(theme.fgMuted);
  const s = await render([lab("connected"), oftc("disconnected")], [at("oftc", "#rust")]);
  const rows = (await s.screen()).map((r) => r.trim());
  expect(rows.filter(Boolean)[2]).toBe("#rust oftc");
  expect((await s.colorOf("#rust oftc")).equals(muted)).toBe(true);
});

test("a pinned row has no close mark, and a middle click does not close it; a left click selects it", async () => {
  const s = await render([lab("connected"), oftc()], [at("lab", "erin")]);
  const y = await s.rowOf("erin lab");
  await act(() => s.mockMouse.moveTo(3, y));
  expect((await s.screen())[y]).not.toContain("×");
  await act(() => s.mockMouse.click(3, y, 1));
  expect(s.closed).toEqual([]);
  await act(() => s.mockMouse.click(3, y));
  expect(s.selected).toEqual(["erin"]);
});

test("a narrow row cuts the name and keeps its server whole", () => {
  const buf = buffer("#rust-offtopic");
  expect(pinnedLabel(buf, "libera", true, 17)).toEqual({ name: "#rust-off…", suffix: " libera" });
  expect(pinnedLabel(buf, "libera", true, 30)).toEqual({ name: "#rust-offtopic", suffix: " libera" });
  expect(pinnedLabel(buf, "libera", false, 10)).toEqual({ name: "#rust-off…", suffix: "" });
  // No room for the name: the name alone, cut.
  expect(pinnedLabel(buf, "libera", true, 8)).toEqual({ name: "#rust-o…", suffix: "" });
});

test("a narrow sidebar shows the cut name with its server whole", async () => {
  const server = lab("connected");
  addBuffer(server, buffer("#rust-offtopic-chat"));
  const s = await render([server, oftc()], [at("lab", "#rust-offtopic-chat")], 20);
  const row = (await s.screen())[await s.rowOf("#rust-of")]!;
  expect(row.trim()).toMatch(/^#rust-of.*… lab$/);
});

test("the sidebar is wide enough for a pinned name with its server", () => {
  const servers = [lab("connected"), oftc()];
  addBuffer(servers[0]!, buffer("#a-long-channel"));
  const without = sidebarWidth(servers);
  expect(sidebarWidth(servers, [at("lab", "#a-long-channel")])).toBe(without + " lab".length);
});

test("the header of a server honk stopped retrying ends with its own glyph", async () => {
  const s = await render([lab("error"), oftc("connected")]);
  const rows = (await s.screen()).map((r) => r.trim());
  expect(rows).toContainEqual(expect.stringMatching(/^lab +⊘$/));
  expect(rows).toContainEqual(expect.stringMatching(/^oftc +●$/));
});

test("a server reached through a Bouncer shows it, muted, after its name; a direct one shows nothing", async () => {
  const muted = parseColor(theme.fgMuted);
  const bouncer = lab("connected");
  bouncer.bouncer = "soju";
  const s = await render([bouncer, oftc("connected")]);
  const rows = (await s.screen()).map((r) => r.trim());
  expect(rows).toContainEqual(expect.stringMatching(/^lab soju +●$/));
  expect(rows).toContainEqual(expect.stringMatching(/^oftc +●$/));
  expect((await s.colorOf("soju")).equals(muted)).toBe(true);
});

test("a narrow server row cuts the name and keeps its via whole", () => {
  const s = lab("connected");
  s.name = "OverTheWire";
  s.bouncer = "soju";
  expect(serverLabel(s, 20)).toEqual({ name: "OverTheWire", suffix: " soju" });
  expect(serverLabel(s, 12)).toEqual({ name: "OverTh…", suffix: " soju" });
  // No room for the name: the name alone, cut.
  expect(serverLabel(s, 6)).toEqual({ name: "OverT…", suffix: "" });
  // A long via from the config is cut, so the name keeps its room.
  s.config = { ...s.config, via: "bnc.example.net" };
  expect(serverLabel(s, 30).suffix).toBe(" bnc.examp…");
});

test("the sidebar is wide enough for a server name with its via", () => {
  const s = lab("connected");
  s.name = "irc.overthewire.org";
  const without = sidebarWidth([s]);
  s.bouncer = "soju";
  expect(sidebarWidth([s])).toBe(without + " soju".length);
});

test("each server's name has its own color, picked from its name as a nick's is", async () => {
  const s = await render([lab("connected"), oftc("connected")]);
  const [labColor, oftcColor] = serverColors(["lab", "oftc"]);
  expect((await s.colorOf("lab")).equals(parseColor(labColor!))).toBe(true);
  expect((await s.colorOf("oftc")).equals(parseColor(oftcColor!))).toBe(true);
});

test("with the filter on, the sidebar shows the Pinned, unread and active Buffers, and hides the read ones", async () => {
  const s = lab("connected");
  addBuffer(s, buffer("#bun"));
  addBuffer(s, buffer("#zig"));
  const sidebar = await render(s, [at("lab", "#bun")], 24, {
    hideRead: true,
    active: at("lab", "erin"),
  });
  const text = (await sidebar.screen()).join("\n");
  expect(text).toContain("#bun");
  expect(text).toContain("#rust");
  expect(text).toContain("  erin");
  expect(text).not.toContain("#zig");
  expect(text).not.toContain("*status");
});

test("with the filter on, *status shows while its Server is not connected", async () => {
  const off = lab("disconnected");
  findBuffer(off, "#rust")!.unread = 0;
  const sidebar = await render(off, [], 24, { hideRead: true, active: at("lab", "#rust") });
  expect((await sidebar.screen()).join("\n")).toContain("*status");
});

test("with the filter on, a Server with nothing to show keeps its header", async () => {
  const quiet = oftc("connected");
  const sidebar = await render([lab("connected"), quiet], [], 24, { hideRead: true });
  const rows = (await sidebar.screen()).map((r) => r.trim());
  expect(rows).toContainEqual(expect.stringMatching(/^oftc +●$/));
  // Only lab's #rust, which has unread Lines.
  expect(rows.filter((r) => r.includes("#rust"))).toHaveLength(1);
});

test("with the filter on, a footer says how many Buffers are hidden, and a click on it shows them all", async () => {
  const sidebar = await render([lab("connected"), oftc("connected")], [], 24, { hideRead: true });
  // Hidden: lab's erin, oftc's *status and #rust. lab's *status is active.
  const y = await sidebar.rowOf("3 hidden");
  expect(y).toBeGreaterThan(0);
  // A Ctrl+click is not a plain click, as on the other rows: it does nothing.
  await act(() => sidebar.mockMouse.click(3, y, 0, { modifiers: { ctrl: true } }));
  expect(sidebar.showAll).toBe(0);
  await act(() => sidebar.mockMouse.click(3, y));
  expect(sidebar.showAll).toBe(1);
});

test("with the filter off, there is no footer", async () => {
  const sidebar = await render(lab("connected"));
  expect((await sidebar.screen()).join("\n")).not.toContain("hidden");
});

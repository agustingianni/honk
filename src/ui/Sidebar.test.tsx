import { afterEach, expect, test } from "bun:test";
import { parseColor } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { addBuffer, createBuffer } from "../irc/buffers.ts";
import { bufferKindFor, STATUS_BUFFER } from "../irc/names.ts";
import type { ConnectionStatus, ServerState } from "../types.ts";
import { Sidebar } from "./Sidebar.tsx";
import { theme } from "../theme.ts";

/** A server "lab" with *status, #rust (3 unread) and erin. */
function lab(status: ConnectionStatus, host = "irc.lab"): ServerState {
  const server = {
    id: "lab",
    name: "lab",
    nick: "goose",
    status,
    casemapping: "rfc1459",
    config: { id: "lab", host, nick: "goose" },
    buffers: {},
    bufferOrder: [],
  } as unknown as ServerState;
  for (const name of [STATUS_BUFFER, "#rust", "erin"]) addBuffer(server, createBuffer(name, bufferKindFor(name)));
  server.buffers["#rust"]!.unread = 3;
  return server;
}

let destroy: (() => void) | undefined;
afterEach(() => destroy?.());

/** The sidebar for `server`, with the screen as text, the mouse, and what was selected or closed. */
async function render(server: ServerState) {
  const selected: string[] = [];
  const closed: string[] = [];
  const { renderOnce, captureCharFrame, captureSpans, mockMouse, renderer } = await testRender(
    <Sidebar
      width={24}
      servers={[server]}
      active={{ serverId: "lab", buffer: STATUS_BUFFER }}
      onSelect={(_id, buf) => void selected.push(buf)}
      onConnectServer={() => {}}
      onClose={(_id, buf) => void closed.push(buf)}
    />,
    { width: 24, height: 12 },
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
  /** Hovers the row that shows `name`, and returns where its close mark is. */
  const markOf = async (name: string) => {
    const y = await rowOf(name);
    await act(() => mockMouse.moveTo(3, y));
    return { x: (await screen())[y]!.indexOf("×"), y };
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
  return { screen, rowOf, markOf, colorOf, bgOf, mockMouse, renderer, selected, closed };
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

test("a press on the close mark closes the row and does not select it", async () => {
  const s = await render(lab("connected"));
  const { x, y } = await s.markOf("@erin");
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

test("the welcome screen's *status has no close mark", async () => {
  const welcome = lab("disconnected", "");
  welcome.id = "local";
  const s = await render(welcome);
  const y = await s.rowOf(STATUS_BUFFER);
  await act(() => s.mockMouse.moveTo(3, y));
  expect((await s.screen())[y]).not.toContain("×");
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
  const { x, y } = await s.markOf("@erin");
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
  server.buffers["#rust"]!.unread = 0;
  const joined = await render(server);
  expect((await joined.colorOf("#rust")).equals(muted)).toBe(false);
  destroy?.();
  server.buffers["#rust"]!.kicked = true;
  const kicked = await render(server);
  expect((await kicked.colorOf("#rust")).equals(muted)).toBe(true);
});

test("a channel that mentions you shows its count filled; a DM's count is not filled", async () => {
  const server = lab("connected");
  server.buffers["#rust"]!.hasMention = true;
  // Every line of a DM is a mention, and its "@" says so already.
  server.buffers["erin"]!.hasMention = true;
  server.buffers["erin"]!.unread = 2;
  // A mention with no unread line, as a kick of you leaves.
  server.buffers[STATUS_BUFFER]!.hasMention = true;
  const s = await render(server);
  const rows = await s.screen();
  const red = parseColor(theme.red);
  expect(rows[await s.rowOf("#rust")]).toContain(" 3 ");
  expect((await s.bgOf("#rust", " 3 ")).equals(red)).toBe(true);
  expect(rows[await s.rowOf(STATUS_BUFFER)]).toContain(" ! ");
  expect((await s.bgOf(STATUS_BUFFER, " ! ")).equals(red)).toBe(true);
  expect(rows[await s.rowOf("@erin")]).toContain(" 2 ");
  expect((await s.bgOf("@erin", " 2 ")).equals(red)).toBe(false);
  // The filled badge says it, so the channel's name keeps its unread color; a DM's stays red.
  expect((await s.colorOf("#rust")).equals(red)).toBe(false);
  expect((await s.colorOf("@erin")).equals(red)).toBe(true);
});

test("a filled count and a plain one keep their digits in the same column", async () => {
  const server = lab("connected");
  server.buffers["#rust"]!.hasMention = true;
  server.buffers["erin"]!.unread = 7;
  const s = await render(server);
  const rows = await s.screen();
  const rust = rows[await s.rowOf("#rust")]!;
  const erin = rows[await s.rowOf("@erin")]!;
  expect(rust.lastIndexOf("3")).toBe(erin.lastIndexOf("7"));
});

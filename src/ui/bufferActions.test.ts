import { expect, test } from "bun:test";
import { putBuffer } from "../irc/buffers.ts";
import { STATUS_BUFFER } from "../irc/names.ts";
import { at, buffer, nicks, server as testServer } from "../testFixtures.ts";
import type { ActiveBuffer, ServerState } from "../types.ts";
import { type ContextMenu, type MenuContext, menuActions } from "./menus.ts";

/**
 * The rows of the menu for `menu`, and what choosing each one does: a command run on a
 * server in a buffer ("lab #go /banlist"), a line typed in the omnibox ("fill ..."), or
 * another omnibox list. `log`: the Log is on, so the menu can search it.
 */
function actionsFor(
  menu: ContextMenu,
  servers: ServerState[],
  opts: { log?: boolean; pins?: ActiveBuffer[] } = {},
): { label: string; runs: string }[] {
  let ran = "";
  return menuActions(menu, servers, context((what) => (ran = what), opts)).map((row) => {
    row.onSelect();
    return { label: row.label, runs: ran };
  });
}

/** A context whose rows tell `ran` what they do; #rust of "lab" is on screen. */
function context(ran: (what: string) => void, { log = true, pins = [] as ActiveBuffer[] } = {}): MenuContext {
  return {
    onOpenDm: (serverId, nick) => ran(`dm ${serverId} ${nick}`),
    onRunCommandOn: (serverId, command, buf) => ran(`${serverId} ${buf ?? STATUS_BUFFER} ${command}`),
    onSearch: log ? (text) => ran(`search ${text}`) : undefined,
    onFill: (text) => ran(`fill ${text}`),
    onSetPinned: (serverId, buf, pinned) => ran(`${pinned ? "pin" : "unpin"} ${serverId} ${buf}`),
    onListChannels: (serverId) => ran(`list ${serverId}`),
    onJoinOn: (serverId) => ran(`join on ${serverId}`),
    active: at("lab", "#rust"),
    pins,
    dcc: false,
  };
}

const labels = (menu: ContextMenu, servers: ServerState[]) => actionsFor(menu, servers).map((a) => a.label);

/** "lab" with #rust (goose and alice in it), #go and a DM with alice. */
function lab(extra: Partial<ServerState> = {}): ServerState {
  return testServer(
    "lab",
    [buffer(STATUS_BUFFER), buffer("#rust", { users: nicks("goose", "alice") }), buffer("#go"), buffer("alice")],
    extra,
  );
}

const onLab = (name: string): ContextMenu => ({ kind: "buffer", serverId: "lab", buffer: name });

test("a channel offers Set Topic, Ban List, Close, Pin, Load Older Messages, Search and Clear, each on that channel", () => {
  expect(actionsFor(onLab("#go"), [lab()])).toEqual([
    // The line runs in the buffer on screen, so it names the channel.
    { label: "Set Topic...", runs: "fill /topic #go " },
    { label: "Ban List", runs: "lab #go /banlist" },
    { label: "Close #go", runs: "lab #go /close #go" },
    { label: "Pin #go", runs: "pin lab #go" },
    { label: "Load Older Messages", runs: "lab #go /history" },
    { label: "Search #go", runs: "search in:#go on:lab" },
    { label: "Clear Buffer", runs: "lab #go /clear" },
  ]);
});

test("a Buffer's menu names it as it is spelled, also when the sidebar gives its key (#730)", () => {
  const server = testServer("lab", [buffer(STATUS_BUFFER), buffer("#Go"), buffer("Dave")]);
  // The sidebar and the active Buffer hold keys: "#go", not "#Go".
  expect(labels(onLab("#go"), [server])).toContain("Close #Go");
  expect(actionsFor(onLab("#go"), [server])).toContainEqual({ label: "Ban List", runs: "lab #Go /banlist" });
  expect(labels(onLab("dave"), [server])).toContain("Close DM with Dave");
});

test("a kicked channel offers Rejoin in place of Set Topic and Ban List", () => {
  const kicked = lab();
  putBuffer(kicked, "#go", buffer("#go", { kicked: true }));
  const rows = actionsFor(onLab("#go"), [kicked]);
  expect(rows.slice(0, 2)).toEqual([
    { label: "Rejoin #go", runs: "lab #go /join" },
    { label: "Close #go", runs: "lab #go /close #go" },
  ]);
  expect(rows.map((r) => r.label)).not.toContain("Ban List");
});

test("a channel refused for a key offers to join with a key: the input gets the command", () => {
  const refused = lab();
  putBuffer(refused, "#go", buffer("#go", { kicked: true, needsKey: true }));
  const rows = actionsFor(onLab("#go"), [refused]);
  expect(rows[0]).toEqual({ label: "Join #go with a Key...", runs: "fill /join #go " });
  expect(rows[1]).toEqual({ label: "Rejoin #go", runs: "lab #go /join" });
});

test("a pinned channel offers Unpin", () => {
  const rows = actionsFor(onLab("#go"), [lab()], { pins: [at("lab", "#go")] });
  expect(rows).toContainEqual({ label: "Unpin #go", runs: "unpin lab #go" });
});

test("a DM offers the nick's actions but Message, then Close, Pin and the chat rows", () => {
  expect(labels(onLab("alice"), [lab()])).toEqual([
    "Whois alice",
    "Search alice's messages",
    "Ignore alice",
    "Close DM with alice",
    "Pin @alice",
    "Load Older Messages",
    "Clear Buffer",
  ]);
  expect(actionsFor(onLab("alice"), [lab()])[0]!.runs).toBe("lab alice /whois alice");
});

test("a connected server's row offers List Channels, Join a Channel, Reconnect, Disconnect and Close", () => {
  // Not Reconnect first: an Enter right after the menu opens must not drop the link.
  expect(actionsFor(onLab(STATUS_BUFFER), [lab()])).toEqual([
    { label: "List Channels on lab", runs: "list lab" },
    { label: "Join a Channel...", runs: "join on lab" },
    { label: "Reconnect lab", runs: "lab *status /connect" },
    { label: "Disconnect lab", runs: "lab *status /disconnect" },
    { label: "Close lab", runs: "lab *status /close" },
    { label: "Clear Buffer", runs: "lab *status /clear" },
  ]);
});

test("a server that is down offers Connect and Close", () => {
  expect(labels(onLab(STATUS_BUFFER), [lab({ status: "disconnected" })])).toEqual([
    "Connect lab",
    "Close lab",
    "Clear Buffer",
  ]);
});

test("the demo server, with no host, offers no server actions", () => {
  const demo = lab();
  demo.config.host = "";
  expect(labels(onLab(STATUS_BUFFER), [demo])).toEqual(["Clear Buffer"]);
});

test("with the Log off, there is no Search row", () => {
  expect(actionsFor(onLab("#go"), [lab()], { log: false }).map((r) => r.label)).not.toContain("Search #go");
});

test("a channel name in a message that you are in, in any case, offers that channel's rows", () => {
  const inText: ContextMenu = { kind: "channel", serverId: "lab", channel: "#GO" };
  expect(labels(inText, [lab()])).toEqual(labels(onLab("#go"), [lab()]));
});

test("a channel name in a message that you are not in offers Join on each connected server, this one first, and Search", () => {
  const beta = testServer("beta", [buffer(STATUS_BUFFER)]);
  const down = testServer("down", [buffer(STATUS_BUFFER)], { status: "disconnected" });
  const inGo = testServer("gamma", [buffer(STATUS_BUFFER), buffer("#elixir")]);
  const inText: ContextMenu = { kind: "channel", serverId: "lab", channel: "#elixir" };
  // gamma is in #elixir already, and "down" cannot join.
  expect(actionsFor(inText, [beta, down, inGo, lab()])).toEqual([
    { label: "+ Join #elixir", runs: "lab *status /join #elixir" },
    { label: "+ Join #elixir", runs: "beta *status /join #elixir" },
    { label: "Search #elixir", runs: "search in:#elixir" },
  ]);
});

test("a server where you were kicked from the channel, or only have it from a link, still offers Join", () => {
  const kicked = testServer("kicked", [buffer(STATUS_BUFFER), buffer("#elixir", { kicked: true })]);
  const linked = testServer("linked", [buffer(STATUS_BUFFER), buffer("#elixir", { joinOnEnter: true })]);
  const inText: ContextMenu = { kind: "channel", serverId: "lab", channel: "#elixir" };
  expect(actionsFor(inText, [lab(), kicked, linked]).map((a) => a.runs)).toEqual([
    "lab *status /join #elixir",
    "kicked *status /join #elixir",
    "linked *status /join #elixir",
    "search in:#elixir",
  ]);
});

test("each row says which group it belongs to, for the > list's labels", () => {
  const rows = menuActions(onLab("#go"), [lab()], context(() => {}, { log: false }));
  expect(rows.map((r) => `${r.group}: ${r.label}`)).toEqual([
    "Channel: Set Topic...",
    "Channel: Ban List",
    "Channel: Close #go",
    "Sidebar: Pin #go",
    "Chat: Load Older Messages",
    "Chat: Clear Buffer",
  ]);
});

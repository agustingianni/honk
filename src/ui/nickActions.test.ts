import { expect, test } from "bun:test";
import { buffer, server as testServer } from "../testFixtures.ts";
import type { NickEntry, ServerState } from "../types.ts";
import { nickActions } from "./menus.ts";

/** A PREFIX with owners, admins and halfops. */
const OWNERS = "(qaohv)~&@%+";

/**
 * The labels of `nick`'s actions in `buffer` on `server`, and what choosing each one
 * does. `log`: the Log is on, so the menu can search it.
 */
function actionsFor(
  server: ServerState,
  nick = "alice",
  { dcc = false, log = true, buffer = "#rust", relay = undefined as string | undefined, bridges = false } = {},
): { label: string; runs: string }[] {
  let ran = "";
  const ctx = {
    ...(bridges && { onSetBridges: (serverId: string, list: string[]) => void (ran = `bridges ${serverId} ${JSON.stringify(list)}`) }),
    onOpenDm: (serverId: string, who: string) => void (ran = `dm ${serverId} ${who}`),
    onRunCommandOn: (serverId: string, command: string, buf?: string) => void (ran = `${serverId} ${buf} ${command}`),
    onSearch: log ? (text: string) => void (ran = `search ${text}`) : undefined,
    onFill: (text: string) => void (ran = `fill ${text}`),
    dcc,
  };
  return nickActions({ serverId: server.id, buffer, nick, ...(relay && { relay }) }, server, ctx).map((row) => {
    row.onSelect();
    return { label: row.label, runs: ran };
  });
}

const labels = (server: ServerState, nick = "alice") => actionsFor(server, nick).map((a) => a.label);

/** "lab" in #rust with goose (you) and alice, with these ranks. */
function lab(mine = "", hers: Partial<NickEntry> = {}, prefix?: string): ServerState {
  const users: NickEntry[] = [{ prefix: mine, nick: "goose" }, { prefix: "", nick: "alice", ...hers }];
  return testServer("lab", [buffer("#rust", { users })], prefix ? { modeSyntax: { prefix, chanmodes: "" } } : {});
}

test("anyone gets Message, Whois, Search and Ignore", () => {
  expect(actionsFor(lab())).toEqual([
    { label: "Message alice", runs: "dm lab alice" },
    { label: "Whois alice", runs: "lab #rust /whois alice" },
    { label: "Search alice's messages", runs: "search from:alice on:lab" },
    { label: "Ignore alice", runs: "lab #rust /ignore alice" },
  ]);
});

test("a nick on the ignore list offers Unignore, in any case", () => {
  const ignoring = lab();
  ignoring.config.ignore = ["ALICE ctcp"];
  expect(actionsFor(ignoring).map((a) => a.runs)).toContain("lab #rust /unignore alice");
});

test("a server with no ignore list (the demo) offers no Ignore", () => {
  const demo = lab();
  demo.config.host = "";
  expect(labels(demo)).not.toContain("Ignore alice");
});

test("Send a file shows only with DCC on, and fills in /dcc send for the path", () => {
  expect(labels(lab())).not.toContain("Send a File to alice...");
  expect(actionsFor(lab(), "alice", { dcc: true })).toContainEqual({
    label: "Send a File to alice...",
    runs: "fill /dcc send alice ",
  });
});

test("your own nick, in any case, offers only Whois", () => {
  expect(labels(lab("@"), "Goose")).toEqual(["Whois Goose"]);
});

test("an operator gets Op, Voice, Kick, Ban and Kickban, run in the channel", () => {
  expect(actionsFor(lab("@")).slice(4)).toEqual([
    { label: "Op alice", runs: "lab #rust /op alice" },
    { label: "Voice alice", runs: "lab #rust /voice alice" },
    { label: "Kick alice", runs: "lab #rust /kick alice" },
    { label: "Ban alice", runs: "lab #rust /ban alice" },
    { label: "Kickban alice", runs: "lab #rust /kickban alice" },
  ]);
});

test("with the Log off, there is no Search row", () => {
  expect(actionsFor(lab(), "alice", { log: false }).map((a) => a.label)).toEqual([
    "Message alice",
    "Whois alice",
    "Ignore alice",
  ]);
});

test("Op and Voice turn into Deop and Devoice when she has them, from all her ranks", () => {
  const op = labels(lab("@", { prefix: "@" }));
  expect(op).toContain("Deop alice");
  expect(op).toContain("Voice alice");
  // With multi-prefix, "@" hides her voice in `prefix`; `ranks` has both.
  const both = labels(lab("@", { prefix: "@", ranks: "@+" }));
  expect(both).toContain("Deop alice");
  expect(both).toContain("Devoice alice");
  expect(both).not.toContain("Voice alice");
});

test("on a server with halfops, an operator also gets Halfop, run as /halfop", () => {
  expect(actionsFor(lab("~", {}, OWNERS))).toContainEqual({ label: "Halfop alice", runs: "lab #rust /halfop alice" });
  expect(actionsFor(lab("@", { prefix: "%" }, OWNERS))).toContainEqual({
    label: "Dehalfop alice",
    runs: "lab #rust /dehalfop alice",
  });
  expect(labels(lab("@"))).not.toContain("Halfop alice");
});

test("a halfop gets Voice and Kick, but no Op, Halfop or Ban", () => {
  expect(labels(lab("%", {}, OWNERS)).slice(4)).toEqual(["Voice alice", "Kick alice"]);
});

test("the channel's name in another case still finds her ranks", () => {
  const rows = actionsFor(lab("@", { prefix: "@" }), "alice", { buffer: "#RUST" }).map((a) => a.label);
  expect(rows).toContain("Deop alice");
});

test("no channel actions on someone who outranks you: /kickban would send the ban first", () => {
  const plain = ["Message alice", "Whois alice", "Search alice's messages", "Ignore alice"];
  // An operator on an owner; a halfop on an operator or another halfop.
  expect(labels(lab("@", { prefix: "~" }, OWNERS))).toEqual(plain);
  expect(labels(lab("%", { prefix: "@" }, OWNERS))).toEqual(plain);
  expect(labels(lab("%", { prefix: "%" }, OWNERS))).toEqual(plain);
  // An operator may act on another operator, as IRC servers allow.
  expect(labels(lab("@", { prefix: "@" }))).toContain("Kick alice");
});

test("voice alone gives no channel actions", () => {
  expect(labels(lab("+"))).toEqual(["Message alice", "Whois alice", "Search alice's messages", "Ignore alice"]);
});

test("a Relayed name offers only Search, Ignore, and Whois of its Bridge bot", () => {
  expect(actionsFor(lab(), "carol.21", { relay: "d", bridges: true })).toEqual([
    { label: "Search carol.21's messages", runs: "search from:carol.21 on:lab" },
    { label: "Ignore carol.21", runs: "lab #rust /ignore carol.21" },
    { label: "Whois d", runs: "lab #rust /whois d" },
  ]);
});

test("a Relayed name with a space offers only Whois of its Bridge bot: search and /ignore take one word", () => {
  expect(actionsFor(lab(), "Dave Kim", { relay: "d" }).map((a) => a.label)).toEqual(["Whois d"]);
});

test("Treat as a bridge adds the nick to the server's bridges; on a Bridge bot it takes it out", () => {
  const server = lab();
  server.config.bridges = ["relay"];
  expect(actionsFor(server, "alice", { bridges: true }).at(-1)).toEqual({
    label: "Treat alice as a bridge",
    runs: 'bridges lab ["relay","alice"]',
  });
  server.config.bridges = ["relay", "ALICE!*@bridge.example.org"];
  expect(actionsFor(server, "alice", { bridges: true }).at(-1)).toEqual({
    label: "Stop treating alice as a bridge",
    runs: 'bridges lab ["relay"]',
  });
});

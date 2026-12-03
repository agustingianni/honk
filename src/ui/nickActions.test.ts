import { expect, test } from "bun:test";
import { buffer, server as testServer } from "../testFixtures.ts";
import type { NickEntry, ServerState } from "../types.ts";
import { nickActions } from "./Omnibox.tsx";

/** The labels of `nick`'s actions in #rust on `server`, and what choosing each one does. */
function actionsFor(server: ServerState, nick = "alice", dcc = false): { label: string; runs: string }[] {
  let ran = "";
  const ctx = {
    onOpenDm: (serverId: string, who: string) => void (ran = `dm ${serverId} ${who}`),
    onRunCommandOn: (serverId: string, command: string, buf?: string) => void (ran = `${serverId} ${buf} ${command}`),
    onSearch: (text: string) => void (ran = `search ${text}`),
    onFill: (text: string) => void (ran = `fill ${text}`),
    dcc,
  };
  return nickActions({ serverId: server.id, buffer: "#rust", nick }, server, ctx).map((row) => {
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
  expect(actionsFor(lab(), "alice", true)).toContainEqual({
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

test("Op and Voice turn into Deop and Devoice when she has them, from all her ranks", () => {
  expect(labels(lab("@", { prefix: "@" }))).toContain("Deop alice");
  expect(labels(lab("@", { prefix: "@" }))).toContain("Voice alice");
  // With multi-prefix, "@" hides her voice in `prefix`; `ranks` has both.
  const both = labels(lab("@", { prefix: "@", ranks: "@+" }));
  expect(both).toContain("Deop alice");
  expect(both).toContain("Devoice alice");
  expect(both).not.toContain("Voice alice");
});

test("on a server with halfops, an operator also gets Halfop, run as /mode +h", () => {
  const owners = "(qaohv)~&@%+";
  expect(actionsFor(lab("~", {}, owners))).toContainEqual({ label: "Halfop alice", runs: "lab #rust /mode +h alice" });
  expect(actionsFor(lab("@", { prefix: "%" }, owners))).toContainEqual({
    label: "Dehalfop alice",
    runs: "lab #rust /mode -h alice",
  });
  expect(labels(lab("@"))).not.toContain("Halfop alice");
});

test("a halfop gets Voice and Kick, but no Op, Halfop or Ban", () => {
  expect(labels(lab("%", {}, "(qaohv)~&@%+")).slice(4)).toEqual(["Voice alice", "Kick alice"]);
});

test("voice alone gives no channel actions", () => {
  expect(labels(lab("+"))).toEqual(["Message alice", "Whois alice", "Search alice's messages", "Ignore alice"]);
});

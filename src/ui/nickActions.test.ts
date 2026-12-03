import { expect, test } from "bun:test";
import { buffer, server as testServer } from "../testFixtures.ts";
import type { ServerState } from "../types.ts";
import { nickActions } from "./Omnibox.tsx";

/** The labels of alice's actions in #rust on `server`, and what choosing each one runs. */
function actionsFor(server: ServerState, nick = "alice"): { label: string; runs: string }[] {
  let ran = "";
  const handlers = {
    onOpenDm: (serverId: string, who: string) => void (ran = `dm ${serverId} ${who}`),
    onRunCommandOn: (serverId: string, command: string, buf?: string) => void (ran = `${serverId} ${buf} ${command}`),
  };
  return nickActions({ serverId: server.id, buffer: "#rust", nick }, server, handlers).map((row) => {
    row.onSelect();
    return { label: row.label, runs: ran };
  });
}

const rust = () => buffer("#rust", { users: [{ prefix: "", nick: "goose" }, { prefix: "", nick: "alice" }] });

test("a nick on the ignore list offers Unignore, in any case; others offer Ignore", () => {
  expect(actionsFor(testServer("lab", [rust()]))).toEqual([
    { label: "Message alice", runs: "dm lab alice" },
    { label: "Whois alice", runs: "lab #rust /whois alice" },
    { label: "Ignore alice", runs: "lab #rust /ignore alice" },
  ]);
  const ignoring = testServer("lab", [rust()]);
  ignoring.config.ignore = ["ALICE ctcp"];
  expect(actionsFor(ignoring).map((a) => a.runs)).toContain("lab #rust /unignore alice");
});

test("a server with no ignore list (the demo) offers no Ignore", () => {
  const demo = testServer("demo", [rust()]);
  demo.config.host = "";
  expect(actionsFor(demo).map((a) => a.label)).toEqual(["Message alice", "Whois alice"]);
});

test("your own nick, in any case, offers only Whois", () => {
  expect(actionsFor(testServer("lab", [rust()]), "Goose").map((a) => a.label)).toEqual(["Whois Goose"]);
});

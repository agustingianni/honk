import { beforeEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  defaultStatePath,
  defaultStsPath,
  pinsOfServers,
  rememberedToRestore,
  emptyState,
  loadState,
  MAX_RECENT_ACTIONS,
  saveState,
  withServerEntries,
  withActionUsed,
} from "./state.ts";
import { tempDir } from "./testTempDir.ts";

let dir: string;
beforeEach(() => {
  dir = tempDir("state");
});

test("the state file follows XDG_STATE_HOME, else ~/.local/state", () => {
  expect(defaultStatePath({ XDG_STATE_HOME: "/x/state" })).toBe("/x/state/honk/state.json");
  expect(defaultStatePath({})).toEndWith("/.local/state/honk/state.json");
});

test("the STS policies are kept next to the state file", () => {
  expect(defaultStsPath({ XDG_STATE_HOME: "/x/state" })).toBe("/x/state/honk/sts.json");
  expect(defaultStsPath({})).toEndWith("/.local/state/honk/sts.json");
});

test("a used action becomes the most recent", () => {
  let recent = withActionUsed({}, "cmd-clear");
  recent = withActionUsed(recent, "cmd-theme");
  expect(recent).toEqual({ "cmd-clear": 1, "cmd-theme": 2 });
  recent = withActionUsed(recent, "cmd-clear");
  expect(recent).toEqual({ "cmd-theme": 1, "cmd-clear": 2 });
});

test("only the newest actions are kept, and the numbers stay small", () => {
  let recent: Record<string, number> = {};
  for (let i = 0; i < MAX_RECENT_ACTIONS + 10; i++) recent = withActionUsed(recent, `a${i}`);
  expect(Object.keys(recent)).toHaveLength(MAX_RECENT_ACTIONS);
  expect(recent.a0).toBeUndefined();
  expect(recent[`a${MAX_RECENT_ACTIONS + 9}`]).toBe(MAX_RECENT_ACTIONS);
});

test("saved state loads back", () => {
  const path = join(dir, "nested", "honk", "state.json");
  const state = {
    recentActions: { "cmd-clear": 1, "cmd-reconnect": 2 },
    openDms: {},
    pins: [],
    channelRenames: { libera: { "#honk": "#goose" } },
    motds: { libera: "3f2a9c41d07be815" },
    servers: [
      { id: "ircs.overthewire.org", host: "ircs.overthewire.org", port: 6697, tls: true, nick: "goose", channels: ["#wargames"], name: "OverTheWire", connect: true },
    ],
  };
  saveState(path, state);
  expect(loadState(path)).toEqual(state);
  expect(JSON.parse(readFileSync(path, "utf8")).version).toBe(1);
});

test("a missing or broken file is an empty state", () => {
  expect(loadState(join(dir, "none.json"))).toEqual(emptyState());
  const path = join(dir, "state.json");
  for (const text of ["{oops", "null", "[]", '{"recentActions": [1]}', '{"recentActions": "x"}']) {
    writeFileSync(path, text);
    expect(loadState(path)).toEqual(emptyState());
  }
});

test("entries that are not numbers are dropped, the rest renumbered", () => {
  const path = join(dir, "state.json");
  writeFileSync(path, JSON.stringify({ recentActions: { a: 7, b: "x", c: 3, d: null } }));
  expect(loadState(path).recentActions).toEqual({ c: 1, a: 2 });
});

test("the open DMs of each server load back, in their order", () => {
  const path = join(dir, "state.json");
  const openDms = { libera: ["erin", "NickServ"], oftc: ["bob"] };
  saveState(path, { ...emptyState(), openDms });
  expect(loadState(path).openDms).toEqual(openDms);
});

test("a broken openDms keeps the recent actions and drops what is not a nick", () => {
  const path = join(dir, "state.json");
  writeFileSync(path, JSON.stringify({ recentActions: { a: 1 }, openDms: ["erin"] }));
  expect(loadState(path)).toEqual({ ...emptyState(), recentActions: { a: 1 } });
  writeFileSync(
    path,
    JSON.stringify({ recentActions: {}, openDms: { libera: ["erin", 3, "", null], oftc: "bob", x: [] } }),
  );
  expect(loadState(path).openDms).toEqual({ libera: ["erin"] });
});

test("new open DMs replace only the servers of this run, so another config keeps its DMs", () => {
  const saved = { libera: ["erin"], oftc: ["bob"] };
  expect(withServerEntries(saved, ["libera"], { libera: ["dave", "erin"] })).toEqual({
    libera: ["dave", "erin"],
    oftc: ["bob"],
  });
  // A server of this run with no DM open now loses its entry.
  expect(withServerEntries(saved, ["libera", "oftc"], { libera: ["erin"] })).toEqual({ libera: ["erin"] });
});


test("the pins load back as one ordered list", () => {
  const path = join(dir, "state.json");
  const pins = [
    { serverId: "libera", buffer: "#rust" },
    { serverId: "oftc", buffer: "#rust" },
    { serverId: "0x4f", buffer: "_Z4hlpvv" },
  ];
  saveState(path, { ...emptyState(), pins });
  expect(loadState(path).pins).toEqual(pins);
  expect(JSON.parse(readFileSync(path, "utf8")).pins).toEqual([["libera", "#rust"], ["oftc", "#rust"], ["0x4f", "_Z4hlpvv"]]);
});

test("a pin that is not a pair of names is dropped, and the others keep their order", () => {
  const path = join(dir, "state.json");
  writeFileSync(
    path,
    JSON.stringify({ pins: [["oftc", "#rust"], "x", ["libera"], ["libera", ""], ["a", "b", "c"], [1, "#x"], ["libera", "#bun"]] }),
  );
  expect(loadState(path).pins).toEqual([
    { serverId: "oftc", buffer: "#rust" },
    { serverId: "libera", buffer: "#bun" },
  ]);
  writeFileSync(path, JSON.stringify({ pins: { libera: "#rust" } }));
  expect(loadState(path).pins).toEqual([]);
});

test("at startup, the pins of a server no longer in the config are dropped", () => {
  const [rust, gone, bob] = [
    { serverId: "libera", buffer: "#rust" },
    { serverId: "gone", buffer: "#x" },
    { serverId: "oftc", buffer: "bob" },
  ];
  expect(pinsOfServers([rust, gone, bob], ["oftc", "libera"])).toEqual([rust, bob]);
});

test("a channel rename that is not two names is dropped", () => {
  const path = join(dir, "state.json");
  writeFileSync(
    path,
    JSON.stringify({ channelRenames: { libera: { "#honk": "#goose", "#a": "", "#b": 3 }, oftc: ["#x"], x: {} } }),
  );
  expect(loadState(path).channelRenames).toEqual({ libera: { "#honk": "#goose" } });
});

test("a MOTD hash that is not a non-empty string is dropped", () => {
  const path = join(dir, "state.json");
  writeFileSync(path, JSON.stringify({ motds: { libera: "3f2a9c41d07be815", oftc: "", x: 3 } }));
  expect(loadState(path).motds).toEqual({ libera: "3f2a9c41d07be815" });
});

test("a remembered server with a wrong field is dropped, and so is a second one with the same id", () => {
  const path = join(dir, "state.json");
  const good = { id: "a.example", host: "a.example", port: 6697, tls: true, nick: "goose", channels: ["#x", 3, ""], connect: false };
  writeFileSync(
    path,
    JSON.stringify({
      servers: [
        good,
        { ...good, nick: "other" },
        { ...good, id: "b", port: 0 },
        { ...good, id: "c", tls: "yes" },
        { ...good, id: "d", host: "" },
        { ...good, id: "e", password: "secret", name: "" },
        "x",
      ],
    }),
  );
  expect(loadState(path).servers).toEqual([
    { ...good, channels: ["#x"] },
    { id: "e", host: "a.example", port: 6697, tls: true, nick: "goose", channels: ["#x"], connect: false },
  ]);
});

test("a remembered server comes back as a config, unless the config has its host and port or its id", () => {
  const r = (id: string, host: string, port: number) => ({ id, host, port, tls: true, nick: "goose", channels: ["#a"], connect: false });
  const configured = [{ id: "libera", host: "irc.libera.chat", port: 6697, nick: "goose" }];
  expect(
    rememberedToRestore(
      [r("irc.libera.chat", "IRC.libera.chat", 6697), r("libera", "other.example", 6697), r("x.example", "x.example", 7000)],
      configured,
    ),
  ).toEqual([
    { id: "x.example", name: "x.example", host: "x.example", port: 7000, tls: true, nick: "goose", channels: ["#a"], autoConnect: false },
  ]);
});

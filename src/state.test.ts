import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  defaultStatePath,
  defaultStsPath,
  pinsOfServers,
  startedId,
  startServers,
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
    active: { serverId: "libera", buffer: "#rust" },
    channelRenames: { libera: { "#honk": "#goose" } },
    motds: { libera: "3f2a9c41d07be815" },
    sidebarHideRead: true,
    servers: {
      "/home/goose/.config/honk/config.json": [
        { id: "ircs.overthewire.org", host: "ircs.overthewire.org", port: 6697, tls: true, nick: "goose", channels: ["#wargames"], name: "OverTheWire", connect: true },
      ],
    },
  };
  saveState(path, state);
  expect(loadState(path)).toEqual(state);
  expect(JSON.parse(readFileSync(path, "utf8")).version).toBe(1);
});

test("the active buffer is saved as { server, buffer }; anything else loads as none", () => {
  const path = join(dir, "state.json");
  saveState(path, { ...emptyState(), active: { serverId: "libera", buffer: "#rust" } });
  expect(JSON.parse(readFileSync(path, "utf8")).active).toEqual({ server: "libera", buffer: "#rust" });
  for (const active of [["libera", "#rust"], { server: "libera" }, { server: "", buffer: "#rust" }, "libera"]) {
    writeFileSync(path, JSON.stringify({ active }));
    expect(loadState(path).active).toBeNull();
  }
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
      servers: {
        "/x.json": [
        good,
        { ...good, nick: "other" },
        { ...good, id: "b", port: 0 },
        { ...good, id: "c", tls: "yes" },
        { ...good, id: "d", host: "" },
        { ...good, id: "e", password: "secret", name: "" },
        "x",
        ],
        "/y.json": "x",
      },
    }),
  );
  expect(loadState(path).servers).toEqual({
    "/x.json": [
      { ...good, channels: ["#x"] },
      { id: "e", host: "a.example", port: 6697, tls: true, nick: "goose", channels: ["#x"], connect: false },
    ],
  });
});

const remembered = (id: string, host: string, port: number, channels = ["#a"]) => ({
  id,
  host,
  port,
  tls: true,
  nick: "goose",
  channels,
  connect: false,
});

test("remembered servers start after the config's, unless the config has their host and port or their id", () => {
  const configured = [{ id: "libera", host: "irc.libera.chat", port: 6697, nick: "goose" }];
  const saved = [
    remembered("irc.libera.chat", "IRC.libera.chat", 6697),
    remembered("libera", "other.example", 6697),
    remembered("x.example", "x.example", 7000),
  ];
  expect(startServers(configured, undefined, saved)).toEqual([
    { config: configured[0]! },
    {
      config: { id: "x.example", host: "x.example", port: 7000, tls: true, nick: "goose", channels: ["#a"], autoConnect: false },
      added: "remembered",
    },
  ]);
});

test("a config server with no port still replaces the remembered one on 6697", () => {
  const libera = { id: "libera", host: "irc.libera.chat", nick: "goose" };
  expect(startServers([libera], undefined, [remembered("irc.libera.chat", "irc.libera.chat", 6697)])).toEqual([
    { config: libera },
  ]);
});

test("startedId: the id the command line's server got at startup, which can differ from the config's", () => {
  const url = { id: "x.example", host: "x.example", port: 7000, tls: true, nick: "goose", channels: ["#b"], autoConnect: true };
  const added = { id: "x.example", nickGiven: false, link: false };
  // Another remembered server took the id: this one gets its own.
  const taken = startServers([url], added, [remembered("x.example", "x.example", 6697)]);
  expect(startedId([url], taken, "x.example")).toBe("x.example:7000");
  // The remembered server on the same port: its id.
  const back = startServers([url], added, [remembered("xnet", "x.example", 7000)]);
  expect(startedId([url], back, "x.example")).toBe("xnet");
  expect(startedId([url], back, "nope")).toBeUndefined();
});

test("--server for a remembered server keeps what honk remembered, and adds its channels", () => {
  const url = { id: "x.example", name: "x.example", host: "x.example", port: 6697, tls: true, nick: "goose", channels: ["#b"], autoConnect: true };
  const saved = [{ ...remembered("x.example", "x.example", 6697, ["#a", "#c"]), name: "Xnet", nick: "alex" }];
  expect(startServers([url], { id: "x.example", nickGiven: false, link: false }, saved)).toEqual([
    { config: { ...url, name: "Xnet", nick: "alex", channels: ["#a", "#c", "#b"] }, added: "remembered" },
  ]);
  // A nick on the command line wins.
  expect(startServers([url], { id: "x.example", nickGiven: true, link: false }, saved)[0]?.config.nick).toBe("goose");
});

test("a remembered server with a config server's id is left out, also when --server or a link is on its host and port", () => {
  // /connect irc.oftc.net remembered it on 6697. Then the config got its own irc.oftc.net, on 6667.
  const config = { id: "irc.oftc.net", host: "irc.oftc.net", port: 6667, tls: false, nick: "goose" };
  const saved = [remembered("irc.oftc.net", "irc.oftc.net", 6697)];
  // honk ircs://irc.oftc.net:6697: loadConfig gave the link an id of its own.
  const url = { id: "irc.oftc.net:6697", host: "irc.oftc.net", port: 6697, tls: true, nick: "goose", channels: [], autoConnect: true };
  // --server, an ircs:// link, and an irc:// link, which takes a remembered server on any port (serversFor).
  for (const added of [
    { id: url.id, nickGiven: false, link: false },
    { id: url.id, nickGiven: false, link: true },
    { id: url.id, nickGiven: false, link: true, plainLink: {} },
  ]) {
    expect(startServers([config, url], added, saved)).toEqual([{ config }, { config: url, added: added.link ? "link" : "new" }]);
  }
});

describe("a server a link opened, which honk never remembers", () => {
  const url = { id: "x.example", name: "x.example", host: "x.example", port: 6697, tls: true, nick: "goose", channels: ["#b"], autoConnect: true };
  const link = (nickGiven: boolean, linkNick = nickGiven) => ({ id: "x.example", nickGiven, link: true, linkNick });

  test("a new one is added for this run only", () => {
    expect(startServers([url], link(false), [])).toEqual([{ config: url, added: "link" }]);
  });

  test("on a remembered server, the link's nick is for this run: honk saves the remembered one", () => {
    const saved = [{ ...remembered("xnet", "x.example", 6697, ["#a"]), name: "Xnet", nick: "alex" }];
    expect(startServers([{ ...url, nick: "evil" }], link(true), saved)).toEqual([
      {
        config: { ...url, id: "xnet", name: "Xnet", nick: "evil", channels: ["#a", "#b"] },
        added: "remembered",
        link: { savedNick: "alex", savedConnect: false },
      },
    ]);
    // honk ircs://x.example --nick bob: the nick you typed is saved.
    expect(startServers([{ ...url, nick: "bob" }], link(true, false), saved)[0]?.link?.savedNick).toBe("bob");
  });

  test("on another port of a remembered host, it gets its own id and is not remembered", () => {
    const start = startServers([url], link(false), [remembered("x.example", "x.example", 7000)]);
    expect(start.map((s) => [s.config.id, s.config.port, s.added])).toEqual([
      ["x.example:6697", 6697, "link"],
      ["x.example", 7000, "remembered"],
    ]);
  });
});

test("a URL to another port of a remembered host gets its own id, and both start", () => {
  const url = { id: "x.example", name: "x.example", host: "x.example", port: 7000, tls: true, nick: "goose", channels: [] };
  const saved = [remembered("x.example", "x.example", 6697)];
  const start = startServers([url], { id: "x.example", nickGiven: false, link: false }, saved);
  expect(start.map((s) => [s.config.id, s.config.port, s.added])).toEqual([
    ["x.example:7000", 7000, "new"],
    ["x.example", 6697, "remembered"],
  ]);
});

test("an irc:// link to a remembered TLS server keeps its TLS and port", () => {
  const saved = [remembered("x.example", "x.example", 7000)];
  // honk irc://x.example/ and honk irc://x.example:7000/, as loadConfig gives them.
  const noPort = { id: "x.example", name: "x.example", host: "x.example", port: 6667, tls: false, nick: "goose", channels: [] };
  const withPort = { ...noPort, port: 7000 };
  for (const [url, link] of [[noPort, {}], [withPort, { port: 7000 }]] as const) {
    const start = startServers([url], { id: "x.example", nickGiven: false, link: true, plainLink: link }, saved);
    expect(start.map((s) => [s.config.id, s.config.port, s.config.tls, s.added])).toEqual([["x.example", 7000, true, "remembered"]]);
  }
});

test("an irc:// link with no port prefers the remembered plain-text server on 6667", () => {
  const saved = [remembered("tls", "x.example", 7000), { ...remembered("plain", "x.example", 6667), tls: false }];
  const url = { id: "x.example", name: "x.example", host: "x.example", port: 6667, tls: false, nick: "goose", channels: [] };
  const start = startServers([url], { id: "x.example", nickGiven: false, link: true, plainLink: {} }, saved);
  expect(start.map((s) => [s.config.id, s.config.port, s.config.tls])).toEqual([
    ["plain", 6667, false],
    ["tls", 7000, true],
  ]);
});

describe("a remembered server's certificate pin (#180)", () => {
  const PIN = "6C:BA:6D:CD:E5:AB:D0:54:7F:7A:A8:64:8D:84:76:76:EC:53:1F:4A:C7:0B:76:CE:34:03:05:B8:2D:E5:F2:A2";

  test("loads back; a value that is no fingerprint is dropped, and the server stays", () => {
    const path = join(dir, "state.json");
    const good = { ...remembered("a.example", "a.example", 6697), tlsFingerprint: PIN };
    const bad = { ...remembered("b.example", "b.example", 6697), tlsFingerprint: "abc" };
    writeFileSync(path, JSON.stringify({ servers: { "/x.json": [good, bad] } }));
    expect(loadState(path).servers).toEqual({ "/x.json": [good, remembered("b.example", "b.example", 6697)] });
  });

  test("a pin on a server without TLS is dropped: nothing would check it", () => {
    const path = join(dir, "state.json");
    const plain = { ...remembered("c.example", "c.example", 6667), tls: false };
    writeFileSync(path, JSON.stringify({ servers: { "/x.json": [{ ...plain, tlsFingerprint: PIN }] } }));
    expect(loadState(path).servers).toEqual({ "/x.json": [plain] });
  });

  test("starts with the server, also when a URL takes the remembered one's place", () => {
    const saved = [{ ...remembered("x.example", "x.example", 6697), tlsFingerprint: PIN }];
    expect(startServers([], undefined, saved)[0]?.config.tlsFingerprint).toBe(PIN);
    const url = { id: "x.example", name: "x.example", host: "x.example", port: 6697, tls: true, nick: "goose", channels: [] };
    expect(startServers([url], { id: "x.example", nickGiven: false, link: false }, saved)[0]?.config.tlsFingerprint).toBe(PIN);
  });
});

test("the sidebar's Show Only Pinned and Unread is off unless the file says true", () => {
  const path = join(dir, "state.json");
  expect(emptyState().sidebarHideRead).toBe(false);
  for (const value of ["yes", 1, null]) {
    writeFileSync(path, JSON.stringify({ sidebarHideRead: value }));
    expect(loadState(path).sidebarHideRead).toBe(false);
  }
});

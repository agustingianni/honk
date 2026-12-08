import { expect, test } from "bun:test";
import { fakeClock } from "../fakeClock.ts";
import { ChannelLists, type ChannelListHost } from "./channelList.ts";
import { type ChannelListStore, memoryChannelListStore } from "./channelListStore.ts";

/** A ChannelLists for server "s", with the lines it sends and the emits it made. */
function setup(opts: { elist?: string; network?: string; store?: ChannelListStore } = {}) {
  const clock = fakeClock(1_000_000);
  const sent: string[] = [];
  let emits = 0;
  const host: ChannelListHost = {
    sendList: (_serverId, args) => void sent.push(["LIST", ...args].join(" ")),
    elist: () => opts.elist,
    network: () => opts.network,
    emit: () => void emits++,
  };
  const store = opts.store ?? memoryChannelListStore();
  const lists = new ChannelLists(host, clock, store);
  return { lists, clock, sent, store, emits: () => emits, list: () => lists.get("s") };
}

test("request sends LIST, and the entries become the list at 323", () => {
  const { lists, sent, list, clock } = setup();
  lists.request("s");
  expect(sent).toEqual(["LIST"]);
  expect(list()?.state).toBe("loading");
  lists.entry("s", "#rust", 3, "Rust talk");
  lists.entry("s", "#honk", 2, "");
  expect(list()?.channels).toEqual([]);
  lists.end("s");
  expect(list()).toMatchObject({
    state: "idle",
    updatedAt: clock.now(),
    channels: [
      { name: "#rust", users: 3, topic: "Rust talk" },
      { name: "#honk", users: 2, topic: "" },
    ],
  });
});

test("a request while a LIST runs sends nothing, and the old list stays until 323", () => {
  const { lists, sent, list } = setup();
  lists.request("s");
  lists.entry("s", "#old", 3, "");
  lists.end("s");
  lists.request("s");
  lists.request("s");
  expect(sent).toEqual(["LIST", "LIST"]);
  lists.entry("s", "#new", 4, "");
  expect(list()?.channels.map((c) => c.name)).toEqual(["#old"]);
  lists.end("s");
  expect(list()?.channels.map((c) => c.name)).toEqual(["#new"]);
});

test("while entries arrive, it emits at most every 250 ms with the count so far", () => {
  const { lists, list, clock, emits } = setup();
  lists.request("s");
  const afterRequest = emits();
  for (let i = 0; i < 100; i++) lists.entry("s", `#c${i}`, 3, "");
  expect(emits()).toBe(afterRequest);
  clock.advance(250);
  expect(emits()).toBe(afterRequest + 1);
  expect(list()?.received).toBe(100);
  for (let i = 0; i < 50; i++) lists.entry("s", `#d${i}`, 3, "");
  clock.advance(249);
  expect(emits()).toBe(afterRequest + 1);
  clock.advance(1);
  expect(emits()).toBe(afterRequest + 2);
  expect(list()?.received).toBe(150);
  lists.end("s");
  expect(emits()).toBe(afterRequest + 3);
  expect(list()?.channels).toHaveLength(150);
  clock.advance(1000);
  expect(emits()).toBe(afterRequest + 3);
});

test("drops a * entry (a +p channel on InspIRCd) and strips formatting from topics", () => {
  const { lists, list } = setup();
  lists.request("s");
  lists.entry("s", "*", 5, "");
  lists.entry("s", "#rust", 3, "\x02Rust\x02 \x0304talk\x03 here");
  lists.end("s");
  expect(list()?.channels).toEqual([{ name: "#rust", users: 3, topic: "Rust talk here" }]);
});

test("a 263 retries once after 12 s; a second 263 fails; the old list stays", () => {
  const { lists, list, sent, clock } = setup();
  lists.request("s");
  lists.entry("s", "#old", 3, "");
  lists.end("s");
  lists.request("s");
  lists.refused("s");
  lists.end("s");
  expect(list()).toMatchObject({ state: "retrying", note: "The server is busy. Trying again in 12 s." });
  expect(list()?.channels.map((c) => c.name)).toEqual(["#old"]);
  clock.advance(11_999);
  expect(sent).toEqual(["LIST", "LIST"]);
  clock.advance(1);
  expect(sent).toEqual(["LIST", "LIST", "LIST"]);
  expect(list()?.state).toBe("loading");
  lists.refused("s");
  lists.end("s");
  expect(list()).toMatchObject({ state: "failed", note: "The server is busy. Try again later." });
  expect(list()?.channels.map((c) => c.name)).toEqual(["#old"]);
  clock.advance(60_000);
  expect(sent).toHaveLength(3);
});

test("after a 263 and its retry, a good list clears the note", () => {
  const { lists, list, clock } = setup();
  lists.request("s");
  lists.refused("s");
  lists.end("s");
  clock.advance(12_000);
  lists.entry("s", "#rust", 3, "");
  lists.end("s");
  expect(list()).toMatchObject({ state: "idle", note: undefined });
  expect(list()?.channels).toHaveLength(1);
});

test("a server NOTICE about LIST becomes the note; with no entries after it, the LIST failed", () => {
  const { lists, list } = setup();
  lists.request("s");
  lists.entry("s", "#old", 3, "");
  lists.end("s");
  lists.request("s");
  lists.notice("s", "Welcome to the network!");
  lists.notice("s", "This server requires that you wait 1m0s after connecting before you can use /LIST.");
  lists.end("s");
  expect(list()).toMatchObject({
    state: "failed",
    note: "This server requires that you wait 1m0s after connecting before you can use /LIST.",
  });
  expect(list()?.channels.map((c) => c.name)).toEqual(["#old"]);
});

test("a NOTICE about LIST with a list after it is left out: IRCnet's points to a service that is gone", () => {
  const { lists, list } = setup({ network: "IRCnet" });
  lists.request("s");
  lists.notice("s", 'Usage of /list for listing all channels is deprecated. Please use "/squery alis help" instead.');
  lists.entry("s", "#rust", 3, "");
  lists.end("s");
  expect(list()).toMatchObject({ state: "idle", note: undefined });
  expect(list()?.channels).toHaveLength(1);
});

test("a NOTICE about LIST when no LIST runs changes nothing", () => {
  const { lists, list } = setup();
  lists.notice("s", "Usage of /list is deprecated.");
  expect(list()).toBeUndefined();
});

test("no 323 within 60 s of the last entry: the entries so far become the list, marked incomplete", () => {
  const { lists, list, clock } = setup();
  lists.request("s");
  lists.entry("s", "#a", 3, "");
  clock.advance(30_000);
  lists.entry("s", "#b", 3, "");
  clock.advance(59_999);
  expect(list()?.state).toBe("loading");
  clock.advance(1);
  expect(list()).toMatchObject({ state: "idle", note: "The list may be incomplete.", updatedAt: clock.now() });
  expect(list()?.channels.map((c) => c.name)).toEqual(["#a", "#b"]);
  lists.entry("s", "#late", 3, "");
  lists.end("s");
  expect(list()?.channels.map((c) => c.name)).toEqual(["#a", "#b"]);
});

test("no answer at all within 60 s: the LIST failed and the old list stays", () => {
  const { lists, list, clock } = setup();
  lists.request("s");
  lists.entry("s", "#old", 3, "");
  lists.end("s");
  lists.request("s");
  clock.advance(60_000);
  expect(list()).toMatchObject({ state: "failed", note: "The server did not answer LIST." });
  expect(list()?.channels.map((c) => c.name)).toEqual(["#old"]);
});

test("a dropped connection ends the LIST: the old list stays, and a pending retry is off", () => {
  const { lists, list, sent, clock } = setup();
  lists.request("s");
  lists.entry("s", "#old", 3, "");
  lists.end("s");
  lists.request("s");
  lists.entry("s", "#half", 3, "");
  lists.disconnected("s");
  expect(list()).toMatchObject({ state: "failed", note: "The connection dropped before the list was complete." });
  expect(list()?.channels.map((c) => c.name)).toEqual(["#old"]);
  lists.request("s");
  lists.refused("s");
  lists.end("s");
  lists.disconnected("s");
  clock.advance(60_000);
  expect(sent).toHaveLength(3);
  expect(list()?.state).toBe("failed");
});

test("forget, for a closed server: its retry and timeout stop, its list goes, and restore reads the saved one again", () => {
  const { lists, list, sent, clock } = setup();
  lists.request("s");
  lists.entry("s", "#saved", 3, "");
  lists.end("s");
  // The picker opened: restore found this run's list, and reads the store no more.
  lists.restore("s");
  lists.request("s");
  lists.refused("s");
  lists.end("s");
  expect(list()?.state).toBe("retrying");
  lists.forget("s");
  expect(list()).toBeUndefined();
  clock.advance(60_000);
  expect(sent).toEqual(["LIST", "LIST"]);
  // A LIST cut off by the close: its 60 s timeout never fires.
  lists.request("s");
  lists.forget("s");
  clock.advance(60_000);
  expect(list()).toBeUndefined();
  lists.restore("s");
  expect(list()?.channels.map((c) => c.name)).toEqual(["#saved"]);
});

test("includeSmall sends LIST >0 only when ELIST has U, and the list remembers it", () => {
  const withU = setup({ elist: "CMNTU" });
  withU.lists.request("s", { includeSmall: true });
  expect(withU.sent).toEqual(["LIST >0"]);
  expect(withU.list()?.includeSmall).toBe(true);

  const noU = setup({ elist: "MN" });
  noU.lists.request("s", { includeSmall: true });
  expect(noU.sent).toEqual(["LIST"]);
  expect(noU.list()?.includeSmall).toBe(false);

  const plain = setup({ elist: "U" });
  plain.lists.request("s");
  expect(plain.sent).toEqual(["LIST"]);
  expect(plain.list()?.includeSmall).toBe(false);
});

test("isStale: no list, or one older than 5 minutes", () => {
  const { lists, clock } = setup();
  expect(lists.isStale("s")).toBe(true);
  lists.request("s");
  lists.entry("s", "#rust", 3, "");
  lists.end("s");
  expect(lists.isStale("s")).toBe(false);
  clock.advance(5 * 60_000 - 1);
  expect(lists.isStale("s")).toBe(false);
  clock.advance(1);
  expect(lists.isStale("s")).toBe(true);
});

test("an empty list on a network with alis says how to search with it", () => {
  const cases: [string | undefined, string | undefined][] = [
    ["Libera.Chat", "No channels listed. Try /msg alis LIST *words*"],
    ["EsperNet", "No channels listed. Try /msg alis LIST *words*"],
    ["IRCnet", undefined],
    ["OFTC", undefined],
    [undefined, undefined],
  ];
  for (const [network, note] of cases) {
    const { lists, list } = setup({ network });
    lists.request("s");
    lists.end("s");
    expect(list()).toMatchObject({ state: "idle", channels: [], note });
  }
});

test("a LIST honk did not ask for (/raw LIST) starts at its 321 and fills the list too", () => {
  const { lists, list, sent } = setup();
  lists.entry("s", "#ignored", 3, "");
  lists.start("s");
  lists.entry("s", "#rust", 3, "");
  lists.end("s");
  expect(sent).toEqual([]);
  expect(list()?.channels.map((c) => c.name)).toEqual(["#rust"]);
});

test("the 321 of a LIST honk asked for changes nothing", () => {
  const { lists, list } = setup();
  lists.request("s");
  lists.entry("s", "#a", 3, "");
  lists.start("s");
  lists.entry("s", "#b", 3, "");
  lists.end("s");
  expect(list()?.channels.map((c) => c.name)).toEqual(["#a", "#b"]);
});

test("a 263 for a LIST honk did not ask for (/raw LIST) says the server is busy", () => {
  const { lists, list } = setup();
  lists.refused("s");
  lists.end("s");
  expect(list()).toMatchObject({ state: "failed", note: "The server is busy. Try again later." });
});

test("a NOTICE counts when it mentions list anywhere, such as in listing", () => {
  const { lists, list } = setup();
  lists.request("s");
  lists.notice("s", "Channel LISTING is disabled for unregistered users.");
  lists.end("s");
  expect(list()).toMatchObject({ state: "failed", note: "Channel LISTING is disabled for unregistered users." });
});

const HOUR = 60 * 60_000;
const RUST = { name: "#rust", users: 1051, topic: "Rust language" };

/** A store that holds a list of #rust for server "s", saved at `savedAt` (clock ms). */
function savedAt(savedAt: number): ChannelListStore {
  const store = memoryChannelListStore();
  store.save("s", { savedAt, includeSmall: false, channels: [RUST] });
  return store;
}

test("restore shows the saved list with its age, and a stale one is asked for again", () => {
  const { lists, list } = setup({ store: savedAt(1_000_000 - 3 * HOUR) });
  expect(list()).toBeUndefined();
  lists.restore("s");
  expect(list()).toMatchObject({ state: "idle", channels: [RUST], updatedAt: 1_000_000 - 3 * HOUR });
  expect(lists.isStale("s")).toBe(true);
});

test("a saved list older than 7 days is not shown", () => {
  const { lists, list } = setup({ store: savedAt(1_000_000 - 7 * 24 * HOUR - 1) });
  lists.restore("s");
  expect(list()).toBeUndefined();
});

test("a complete list honk asked for is saved, and the next run shows it with its includeSmall", () => {
  const first = setup({ elist: "U" });
  first.lists.request("s", { includeSmall: true });
  first.lists.entry("s", "#rust", 3, "Rust talk");
  first.lists.end("s");
  expect(first.store.load("s")).toEqual({
    savedAt: 1_000_000,
    includeSmall: true,
    channels: [{ name: "#rust", users: 3, topic: "Rust talk" }],
  });
  const next = setup({ store: first.store });
  next.lists.restore("s");
  expect(next.list()).toMatchObject({ includeSmall: true, channels: [{ name: "#rust" }] });
});

test("a list cut short by the timeout, a /raw LIST, or an empty list is not saved", () => {
  const { lists, clock, store } = setup();
  lists.request("s");
  lists.entry("s", "#partial", 3, "");
  clock.advance(60_000);
  expect(lists.get("s")?.note).toBe("The list may be incomplete.");

  lists.start("s");
  lists.entry("s", "#rust", 3, "");
  lists.end("s");
  expect(lists.get("s")?.channels.map((c) => c.name)).toEqual(["#rust"]);

  lists.request("s");
  lists.end("s");
  expect(lists.get("s")?.channels).toEqual([]);

  expect(store.load("s")).toBeUndefined();
});

test("a 263 and its retry save the list the retry brings", () => {
  const { lists, clock, store } = setup();
  lists.request("s");
  lists.refused("s");
  lists.end("s");
  clock.advance(12_000);
  lists.entry("s", "#rust", 3, "");
  lists.end("s");
  expect(store.load("s")?.channels.map((c) => c.name)).toEqual(["#rust"]);
});

test("a saved list from the future (a wrong clock when it was saved) is not shown", () => {
  const { lists, list } = setup({ store: savedAt(1_000_000 + 2 * HOUR) });
  lists.restore("s");
  expect(list()).toBeUndefined();
});

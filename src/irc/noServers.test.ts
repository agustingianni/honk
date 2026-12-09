import { afterEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { findBuffer } from "./buffers.ts";
import { at } from "../testFixtures.ts";

/**
 * A manager with no servers, as on the welcome screen: no Buffer is on screen, and the
 * Lines from honk go to the snapshot's notices.
 */

let irc: FakeIrcd | undefined;
let m: IrcManager;

const notices = () => m.getSnapshot().notices.map((x) => x.text);
const statusOf = (id: string) => findBuffer(m.getSnapshot().servers.find((s) => s.id === id), STATUS_BUFFER)?.messages.map((x) => x.text) ?? [];
/** Waits for the snapshot, which the manager updates in a microtask. */
const settle = () => Bun.sleep(0);

afterEach(async () => {
  m.disconnectAll();
  await irc?.stop();
  irc = undefined;
});

test("with no servers, no Buffer is on screen and there are no notices", async () => {
  m = new IrcManager();
  await settle();
  expect(m.getSnapshot()).toMatchObject({ servers: [], active: null, notices: [] });
});

test("a notice from honk with no servers goes to the notices", async () => {
  m = new IrcManager();
  m.addAppNotice("honk keeps a log of your chats.");
  await settle();
  expect(notices()).toEqual(["honk keeps a log of your chats."]);
});

test("a command's error with no servers goes to the notices", async () => {
  m = new IrcManager();
  m.handleInput("/connect -x");
  await settle();
  expect(notices().join("\n")).toContain("Unknown option -x.");
});

test("a command's reply with no servers goes to the notices", async () => {
  m = new IrcManager();
  m.handleInput("/close");
  await settle();
  expect(notices()).toEqual(["There is no server to close here."]);
});

test("/clear with no servers empties the notices", async () => {
  m = new IrcManager();
  m.addAppNotice("honk keeps a log of your chats.");
  m.handleInput("/clear");
  await settle();
  expect(notices()).toEqual([]);
});

test("the notices move to the *status of the first server", async () => {
  m = new IrcManager();
  m.addAppNotice("honk keeps a log of your chats.");
  m.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: 1, tls: false, nick: "goose", channels: [], autoConnect: false });
  await settle();
  expect(notices()).toEqual([]);
  expect(statusOf("alpha")).toContain("honk keeps a log of your chats.");
  m.addAppNotice("a newer honk is out.");
  await settle();
  expect(notices()).toEqual([]);
  expect(statusOf("alpha")).toContain("a newer honk is out.");
});

test("/connect from the welcome screen uses its nick, and /close of the last server keeps it", async () => {
  irc = await FakeIrcd.start({ network: "Wargames" });
  m = new IrcManager();
  m.runFromWelcome(`/connect -notls 127.0.0.1 ${irc.port}`, "alex", () => {});
  await until(() => m.getSnapshot().servers[0]?.status === "connected");
  expect(m.getSnapshot().servers[0]?.nick).toBe("alex");
  m.handleInput("/close");
  await settle();
  expect(m.getSnapshot()).toMatchObject({ servers: [], active: null });
  expect(m.welcomeNick()).toBe("alex");
});

test("after /close of the last server, the welcome screen has the nick it used, also one from /nick", async () => {
  irc = await FakeIrcd.start({ network: "Wargames" });
  m = new IrcManager();
  m.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: [], autoConnect: true });
  await until(() => m.getSnapshot().servers[0]?.status === "connected");
  m.handleInput("/nick goose2");
  await until(() => m.getSnapshot().servers[0]?.nick === "goose2");
  m.handleInput("/close");
  await settle();
  expect(m.getSnapshot().servers).toEqual([]);
  expect(m.welcomeNick()).toBe("goose2");
});

test("/connect from the welcome screen with a channel does not open the channel list", async () => {
  irc = await FakeIrcd.start({ network: "Wargames" });
  m = new IrcManager();
  let listed = false;
  m.runFromWelcome(`/connect -notls 127.0.0.1 ${irc.port} #friction`, "alex", () => (listed = true));
  // The list would open at login, which comes before the join.
  await until(() => findBuffer(m.getSnapshot().servers[0], "#friction") !== undefined);
  await settle();
  expect(listed).toBe(false);
});

test("/connect from the welcome screen with no channel opens the channel list at login", async () => {
  irc = await FakeIrcd.start({ network: "Wargames" });
  m = new IrcManager();
  const listed: string[] = [];
  m.runFromWelcome(`/connect -notls 127.0.0.1 ${irc.port}`, "alex", (id) => listed.push(id));
  await until(() => listed.length === 1);
  expect(listed).toEqual([m.getSnapshot().servers[0]!.id]);
});

test("a /connect error from the welcome screen leaves no servers", async () => {
  m = new IrcManager();
  let loggedIn = false;
  m.runFromWelcome("/connect -x", "alex", () => (loggedIn = true));
  await settle();
  expect(m.getSnapshot().servers).toEqual([]);
  expect(notices().join("\n")).toContain("Unknown option -x.");
  expect(loggedIn).toBe(false);
});

/** Adds servers that never connect, in this order. */
function addServers(...ids: string[]): void {
  for (const id of ids) {
    m.addServer({ id, name: id, host: "127.0.0.1", port: 1, tls: false, nick: "goose", channels: [], autoConnect: false });
  }
}

test("a notice from honk with several servers goes to the first one's *status", async () => {
  m = new IrcManager();
  addServers("alpha", "beta");
  m.addAppNotice("A new honk is out.");
  await settle();
  expect(statusOf("alpha")).toContain("A new honk is out.");
  expect(statusOf("beta")).not.toContain("A new honk is out.");
});

test("/demo moves the notices to the *status of its first server", async () => {
  m = new IrcManager();
  m.addAppNotice("honk keeps a log of your chats.");
  m.startDemo();
  await settle();
  const [first, ...others] = m.getSnapshot().servers.map((s) => s.id);
  expect(others.length).toBeGreaterThan(0);
  expect(statusOf(first!)).toContain("honk keeps a log of your chats.");
  for (const id of others) expect(statusOf(id)).not.toContain("honk keeps a log of your chats.");
});

test("closing the server on screen shows the *status of the one above it, or below it for the first", async () => {
  m = new IrcManager();
  addServers("alpha", "beta", "gamma");
  m.setActive("beta", STATUS_BUFFER);
  m.closeServer("beta");
  await settle();
  expect(m.getSnapshot().active).toEqual(at("alpha", STATUS_BUFFER));
  m.closeServer("alpha");
  await settle();
  expect(m.getSnapshot().active).toEqual(at("gamma", STATUS_BUFFER));
  m.closeServer("gamma");
  await settle();
  expect(m.getSnapshot().active).toBeNull();
});

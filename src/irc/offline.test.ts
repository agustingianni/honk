import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { lastLineIndex } from "./offlineTimes.ts";
import { findBuffer } from "./buffers.ts";

/** The offline times a Server keeps, which the chat pane draws as markers (#248). */

let irc: FakeIrcd;
let m: IrcManager;

const server = (id = "alpha") => m.getSnapshot().servers.find((s) => s.id === id)!;
const connected = () => server().status === "connected";
const inHonk = () => irc.channelList()["#honk"]?.some((n) => n === "goose") === true;

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "alpha" });
  m = new IrcManager();
  m.addServer({
    id: "alpha",
    name: "alpha",
    host: "127.0.0.1",
    port: irc.port,
    tls: false,
    nick: "goose",
    channels: ["#honk"],
    autoConnect: false,
  });
  await m.connectServer("alpha");
  await until(() => connected() && inHonk() && Boolean(findBuffer(server(), "#honk")));
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

test("a lost connection starts an offline time, and the reconnect ends it", async () => {
  irc.drop();
  await until(() => server().status === "reconnecting");
  const [open] = server().offline ?? [];
  expect(open?.to).toBeUndefined();

  await m.connectServer("alpha");
  await until(() => connected());
  const [closed, ...rest] = server().offline ?? [];
  expect(rest).toEqual([]);
  expect(closed!.from).toEqual(open!.from);
  expect(closed!.to!.getTime()).toBeGreaterThanOrEqual(open!.from.getTime());
});

test("an offline time starts at the last line honk heard, not when honk noticed the drop", async () => {
  // A sleeping computer: the server's last line, then silence until honk notices.
  // synced() ends with the server's PING, after every reply to what honk asked at login.
  await irc.synced();
  const heard = Date.now();
  await Bun.sleep(50);
  irc.drop();
  await until(() => server().status === "reconnecting");
  const from = server().offline![0]!.from.getTime();
  expect(from).toBeLessThanOrEqual(heard);
  expect(heard - from).toBeLessThan(1000);
});

test("/disconnect starts an offline time, and /connect ends it", async () => {
  m.disconnectServer("alpha");
  await Bun.sleep(0); // The snapshot updates in a microtask.
  expect(server().offline).toEqual([{ from: expect.any(Date), after: expect.any(Array) }]);

  await m.connectServer("alpha");
  await until(() => connected());
  // The History after the reconnect may already have added `filled` (#249).
  expect(server().offline).toEqual([expect.objectContaining({ from: expect.any(Date), to: expect.any(Date) })]);
});

test("/disconnect while honk tries again keeps the same offline time", async () => {
  irc.drop();
  await until(() => server().status === "reconnecting");
  const before = server().offline;
  m.disconnectServer("alpha");
  await Bun.sleep(0); // The snapshot updates in a microtask.
  expect(server().offline).toEqual(before!);
  expect(server().status).toBe("disconnected");
});

test("channels and DMs get no text lines about the drop; the status buffer keeps them", async () => {
  irc.say("alice", "goose", "hi");
  await until(() => Boolean(findBuffer(server(), "alice")));
  irc.drop();
  await until(() => server().status === "reconnecting");
  await m.connectServer("alpha");
  await until(() => connected() && inHonk());
  const systemLines = (name: string) =>
    findBuffer(server(), name)!.messages.filter((x) => x.kind === "system").map((x) => x.text);
  expect(systemLines("alice")).toEqual([]);
  expect(systemLines("#honk").filter((t) => /connection lost|reconnect/i.test(t))).toEqual([]);
  expect(findBuffer(server(), "*status")!.messages.map((x) => x.text)).toContain("Connection lost.");
});

test("an offline time belongs to its own Server only", async () => {
  m.addServer({ id: "beta", name: "beta", host: "127.0.0.1", port: irc.port, tls: false, nick: "gander", autoConnect: false });
  await m.connectServer("beta");
  await until(() => server("beta").status === "connected");
  m.disconnectServer("alpha");
  await Bun.sleep(0);
  expect(server("alpha").offline).toHaveLength(1);
  expect(server("beta").offline).toBeUndefined();
});

test("an offline time remembers the last Line of each channel and DM, not of the status buffer", async () => {
  irc.say("alice", "goose", "hi");
  irc.say("bob", "#honk", "last words");
  await until(() => findBuffer(server(), "#honk")!.messages.some((x) => x.text === "last words"));
  await until(() => Boolean(findBuffer(server(), "alice")));
  const lastId = (name: string) => findBuffer(server(), name)!.messages.at(-1)!.id;
  const expected = [lastId("#honk"), lastId("alice")];
  irc.drop();
  await until(() => server().status === "reconnecting");
  expect([...server().offline![0]!.after].sort()).toEqual(expected.sort());
});

describe("whether History filled the offline time (#249)", () => {
  /** The result for #honk of the last offline time, once honk has one. */
  const fillOfHonk = () => {
    const time = server().offline?.at(-1);
    const messages = findBuffer(server(), "#honk")!.messages;
    const last = time && messages[lastLineIndex(messages, time.after)];
    return last ? time.filled?.[last.id] : undefined;
  };

  /** Says `before` in #honk, drops, runs `whileOffline`, and connects again. */
  async function dropAndReconnect(whileOffline: () => void): Promise<void> {
    irc.say("bob", "#honk", "before");
    await until(() => findBuffer(server(), "#honk")!.messages.some((x) => x.text === "before"));
    irc.drop();
    await until(() => server().status === "reconnecting");
    whileOffline();
    await m.connectServer("alpha");
    await until(() => connected() && inHonk());
  }

  test("Lines said while offline come back, and are counted", async () => {
    await dropAndReconnect(() => {
      irc.say("alice", "#honk", "one");
      irc.say("alice", "#honk", "two");
    });
    await until(() => fillOfHonk() !== undefined);
    expect(fillOfHonk()).toEqual({ kind: "filled", lines: 2 });
  });

  test("nothing said while offline: nothing missed", async () => {
    await dropAndReconnect(() => {});
    await until(() => fillOfHonk() !== undefined);
    expect(fillOfHonk()).toEqual({ kind: "filled", lines: 0 });
  });

  test("more Lines than one reply holds: some may be missing", async () => {
    await dropAndReconnect(() => {
      for (let i = 0; i < 60; i++) irc.say("alice", "#honk", `line ${i}`);
    });
    await until(() => fillOfHonk() !== undefined);
    expect(fillOfHonk()).toEqual({ kind: "missing" });
  });

  test("a server without chathistory: some may be missing", async () => {
    irc.withheldCaps.add("draft/chathistory");
    await dropAndReconnect(() => {});
    await until(() => fillOfHonk() !== undefined);
    expect(fillOfHonk()).toEqual({ kind: "missing" });
  });

  test("a second drop before History came: the earlier offline time may be missing Lines", async () => {
    // No reply: honk still waits for it when the next drop comes.
    await dropAndReconnect(() => irc.failHistoryIn.add("#honk"));
    irc.drop();
    await until(() => server().status === "reconnecting");
    const [first] = server().offline!;
    expect(Object.values(first!.filled ?? {})).toContainEqual({ kind: "missing" });
  });

  test("a History request that fails: some may be missing", async () => {
    await dropAndReconnect(() => {
      irc.failHistory = true;
    });
    await until(() => fillOfHonk() !== undefined);
    expect(fillOfHonk()).toEqual({ kind: "missing" });
  });
});

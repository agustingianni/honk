import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { FAST_RECONNECT, until, selfIn } from "../../dev/fakeircd/testing.ts";
import { DEFAULT_LOG_SETTINGS, type Log, openLog } from "../log/log.ts";
import { tempDir } from "../testTempDir.ts";
import { IrcManager } from "./manager.ts";
import type { MentionRow } from "./mentions.ts";
import { STATUS_BUFFER } from "./names.ts";

/**
 * The Mentions list (#707), at the IrcManager + fakeircd seam: which rows
 * IrcManager.mentions gives, and which of them are unread.
 */

const DAY = 24 * 60 * 60 * 1000;

let ircs: FakeIrcd[] = [];
let m: IrcManager | undefined;
let log: Log | undefined;
let logPath = "";

afterEach(async () => {
  m?.disconnectAll();
  log?.close();
  await Promise.all(ircs.map((irc) => irc.stop()));
  ircs = [];
  m = log = undefined;
});

interface Options {
  /** False: no Log, as with logs.enabled false. */
  log?: boolean;
  /** Writes to the Log before honk starts, as a past run did. */
  seed?: (log: Log) => void;
  ignore?: string[];
  /** More Servers, each on its own fakeircd. */
  more?: string[];
  /** Sets up each fakeircd before honk connects. */
  before?: (irc: FakeIrcd) => void;
}

/** honk on fakeircd as "goose", in #honk, with #honk on screen and you reading it. */
async function start(opts: Options = {}) {
  const path = join(tempDir("mentions"), "logs.db");
  logPath = path;
  if (opts.seed) {
    const seeding = openLog(path, DEFAULT_LOG_SETTINGS).log!;
    opts.seed(seeding);
    seeding.close();
  }
  if (opts.log !== false) log = openLog(path, DEFAULT_LOG_SETTINGS).log!;
  const manager = new IrcManager({ log, markReadDelayMs: 10, protocol: FAST_RECONNECT });
  m = manager;
  const fakes: Record<string, FakeIrcd> = {};
  for (const id of ["net", ...(opts.more ?? [])]) {
    const irc = await FakeIrcd.start({ network: id });
    ircs.push(irc);
    fakes[id] = irc;
    opts.before?.(irc);
    manager.addServer({
      id,
      name: id,
      host: "127.0.0.1",
      port: irc.port,
      tls: false,
      nick: "goose",
      channels: ["#honk"],
      autoConnect: false,
      ignore: opts.ignore,
    });
    await manager.connectServer(id);
    await until(() => irc.channelList()["#honk"]?.some((n) => /goose/.test(n)) === true);
    await until(() => selfIn(m!.getSnapshot().servers.find((s) => s.id === id), "#honk"));
  }
  manager.setActive("net", "#honk");
  manager.setFocused(true);
  manager.noteInput();
  return { fake: fakes.net!, fakes, manager };
}

const buffer = (serverId: string, name: string) =>
  m!.getSnapshot().servers.find((s) => s.id === serverId)?.buffers[name];
const has = (serverId: string, name: string, text: string) =>
  buffer(serverId, name)?.messages.some((x) => x.text.includes(text)) === true;
/** The rows as "unread|read buffer nick: text", newest first. */
const rows = () => m!.mentions().rows.map(describeRow);
const describeRow = (r: MentionRow) =>
  `${r.unread ? "unread" : "read"} ${r.buffer} ${r.nick}: ${r.text}${r.count === undefined ? "" : ` (${r.count})`}`;

/** Lets #honk's read marker go out: you read it, then you leave it for *status. */
async function readAndLeave() {
  await Bun.sleep(50);
  m!.setActive("net", STATUS_BUFFER);
}

/** The link drops, with no QUIT. */
/** How many JOINs fakeircd had when the link last dropped. See rejoinedAndLeft. */
let joinsAtDrop = 0;
const joinsSent = (fake: FakeIrcd) => fake.received.filter((l) => l.command === "JOIN").length;

async function drop(fake: FakeIrcd) {
  joinsAtDrop = joinsSent(fake);
  fake.drop();
  await until(() => m!.getSnapshot().servers[0]!.status !== "connected");
}

/** The link drops, and the dead connection still holds "goose": honk comes back as another nick. */
async function dropHoldingNick(fake: FakeIrcd) {
  fake.holdNick("goose");
  await drop(fake);
}

/**
 * Waits for honk to be back in #honk after a drop, as another nick than goose, and
 * leaves #honk for *status. Honk's rejoin shows no "You joined" to wait for, so this
 * waits for fakeircd to have the JOIN: what it sends later comes after the echo.
 */
async function rejoinedAndLeft(fake: FakeIrcd) {
  await until(() => joinsSent(fake) > joinsAtDrop, 5000);
  await fake.synced();
  expect(m!.getSnapshot().servers[0]!.nick).not.toBe("goose");
  m!.setActive("net", STATUS_BUFFER);
}

describe("IrcManager.mentions", () => {
  /** A past run's Mention of goose in #honk, `daysAgo` days ago. */
  const pastMention = (l: Log, text: string, daysAgo: number, ms = 0) =>
    l.add("net", { name: "#honk", kind: "channel" }, {
      kind: "message", nick: "alice", text, time: Date.now() - daysAgo * DAY + ms, timeFromServer: true, mention: true,
    });

  test("a Mention after the lines you read is unread; one you read is read; other lines are not listed", async () => {
    const { fake } = await start();
    fake.say("alice", "#honk", "goose: did the fix land?");
    fake.say("alice", "#honk", "no mention here");
    await until(() => has("net", "#honk", "no mention here"));
    await readAndLeave();
    fake.say("bob", "#honk", "goose ping");
    fake.say("bob", "#honk", "anyone here?");
    await until(() => buffer("net", "#honk")!.unread === 2);
    expect(rows()).toEqual(["unread #honk bob: goose ping", "read #honk alice: goose: did the fix land?"]);
  });

  test("a Mention you read on another client is read: the server moved your read marker", async () => {
    const { fake } = await start();
    await readAndLeave();
    fake.say("bob", "#honk", "goose ping");
    await until(() => buffer("net", "#honk")!.unread === 1);
    expect(rows()).toEqual(["unread #honk bob: goose ping"]);
    const unreadId = m!.mentions().rows[0]!.id;
    fake.setReadMarker("#honk", Date.now() + 1000);
    await until(() => buffer("net", "#honk")!.unread === 0);
    expect(rows()).toEqual(["read #honk bob: goose ping"]);
    // The same row: a list opened again keeps it selected.
    expect(m!.mentions().rows[0]!.id).toBe(unreadId);
  });

  test("a DM with unread lines is one row with its newest line and the count, even with no Mention in it", async () => {
    const { fake } = await start();
    fake.say("dave", "goose", "hi");
    fake.say("dave", "goose", "are you around?");
    await until(() => buffer("net", "dave")?.unread === 2);
    // A DM you read is no row: its lines are not Mentions.
    fake.say("erin", "goose", "thanks!");
    await until(() => buffer("net", "erin") !== undefined);
    m!.setActive("net", "erin");
    await until(() => buffer("net", "erin")!.unread === 0);
    expect(rows()).toEqual(["unread dave dave: are you around? (2)"]);
  });

  test("Mentions from every Server are listed, newest first, each with its Server", async () => {
    const { fakes } = await start({ more: ["beta"] });
    await readAndLeave();
    fakes.net!.say("alice", "#honk", "goose: first");
    await until(() => has("net", "#honk", "goose: first"));
    await Bun.sleep(5);
    fakes.beta!.say("bob", "#honk", "goose: second");
    await until(() => has("beta", "#honk", "goose: second"));
    expect(m!.mentions().rows.map((r) => [r.serverId, r.text])).toEqual([
      ["beta", "goose: second"],
      ["net", "goose: first"],
    ]);
  });

  test("the lines of people you ignore are left out, also the ones the Log keeps", async () => {
    const { fake } = await start({
      ignore: ["spammer"],
      seed: (l) =>
        l.add("net", { name: "#honk", kind: "channel" }, {
          kind: "message", nick: "spammer", text: "goose: buy now", time: Date.now() - DAY, timeFromServer: true, mention: true,
        }),
    });
    await readAndLeave();
    fake.join("spammer", "#honk");
    fake.say("spammer", "#honk", "goose: buy again");
    fake.say("alice", "#honk", "goose: real question");
    await until(() => has("net", "#honk", "real question"));
    expect(rows()).toEqual(["unread #honk alice: goose: real question"]);
  });

  test("ignored lines do not take the room of the others: 250 from someone you ignore, then one you read", async () => {
    await start({
      ignore: ["spammer"],
      seed: (l) => {
        pastMention(l, "goose: the real one", 2);
        for (let i = 0; i < 250; i++) {
          l.add("net", { name: "#honk", kind: "channel" }, {
            kind: "message", nick: "spammer", text: `goose: buy ${i}`, time: Date.now() - DAY + i, timeFromServer: true, mention: true,
          });
        }
      },
    });
    expect(rows()).toEqual(["read #honk alice: goose: the real one"]);
  });

  test("a bot's Mention and a kick of you are kept", async () => {
    const { fake } = await start();
    await readAndLeave();
    fake.sendRaw(`@bot;time=${new Date().toISOString()} :ci!ci@bots PRIVMSG #honk :goose: build failed`);
    await until(() => has("net", "#honk", "build failed"));
    fake.kick("bob", "#honk", "goose", "too loud");
    await until(() => has("net", "#honk", "kicked you"));
    const list = m!.mentions().rows;
    expect(list.map((r) => [r.nick, r.text])).toEqual([
      ["bob", "bob kicked you from #honk (too loud)"],
      ["ci", "goose: build failed"],
    ]);
    expect(list[0]!.unread).toBe(true);
    // Read from the Log, the kick reads the same.
    m!.disconnectAll();
    log!.close();
    log = openLog(logPath, DEFAULT_LOG_SETTINGS).log!;
    expect(log.mentions(0, 10).map((l) => [l.kind, l.nick, l.text])).toEqual([
      ["kick", "bob", "too loud"],
      ["message", "ci", "goose: build failed"],
    ]);
  });

  test("read Mentions go back 7 days", async () => {
    await start({
      seed: (l) => {
        pastMention(l, "goose: from last week", 8);
        pastMention(l, "goose: from yesterday", 1);
      },
    });
    expect(rows()).toEqual(["read #honk alice: goose: from yesterday"]);
  });

  test("the list stops at 200 rows, the newest ones", async () => {
    await start({ seed: (l) => { for (let i = 0; i < 250; i++) pastMention(l, `goose: ${i}`, 6, i * 1000); } });
    const list = m!.mentions().rows;
    expect(list.length).toBe(200);
    expect(list[0]!.text).toBe("goose: 249");
    expect(list.at(-1)!.text).toBe("goose: 50");
  });

  test("with no Log, the Mentions still in memory are listed, with a note", async () => {
    const { fake } = await start({ log: false });
    fake.say("alice", "#honk", "goose: read this one");
    await until(() => has("net", "#honk", "read this one"));
    await readAndLeave();
    fake.say("bob", "#honk", "goose ping");
    await until(() => buffer("net", "#honk")!.unread === 1);
    const list = m!.mentions();
    expect(list.rows.map(describeRow)).toEqual(["unread #honk bob: goose ping", "read #honk alice: goose: read this one"]);
    expect(list.note).toBe("older mentions need the Log");
  });

  test("a missed Mention of the nick you had before a reconnect stays listed after you read it (#734)", async () => {
    const { fake } = await start();
    await dropHoldingNick(fake);
    fake.say("alice", "#honk", "goose: you there?");
    await until(() => m!.getSnapshot().servers[0]!.status === "connected" && has("net", "#honk", "you there?"), 5000);
    expect(m!.getSnapshot().servers[0]!.nick).not.toBe("goose");
    m!.setActive("net", "#honk");
    m!.noteInput();
    await readAndLeave();
    await until(() => buffer("net", "#honk")!.unread === 0);
    expect(rows()).toEqual(["read #honk alice: goose: you there?"]);
  });

  test("while honk waits to take back the nick you had before a reconnect, a live line that names it is a Mention", async () => {
    // MONITOR tells honk when the nick is free: without it, honk never waits to take it back.
    const { fake } = await start({ before: (irc) => (irc.monitorLimit = 100) });
    const notified: string[] = [];
    m!.onMention((e) => notified.push(e.text));
    await dropHoldingNick(fake);
    await rejoinedAndLeft(fake);
    fake.say("alice", "#honk", "goose: still there?");
    await until(() => buffer("net", "#honk")!.unread === 1);
    expect(buffer("net", "#honk")!.hasMention).toBe(true);
    expect(notified).toEqual(["goose: still there?"]);
    expect(rows()).toEqual(["unread #honk alice: goose: still there?"]);
  });

  test("a nick someone else held when you connected is not yours, even after a drop: a line that names it is no Mention", async () => {
    const { fake } = await start({
      before: (irc) => {
        irc.monitorLimit = 100;
        irc.holdNick("goose");
      },
    });
    // honk is goose_ and waits for goose; the drop happens as goose_.
    expect(m!.getSnapshot().servers[0]!.nick).not.toBe("goose");
    await drop(fake);
    await rejoinedAndLeft(fake);
    fake.say("alice", "#honk", "goose: you around?");
    await until(() => buffer("net", "#honk")!.unread === 1);
    expect(buffer("net", "#honk")!.hasMention).toBe(false);
    expect(rows()).toEqual([]);
  });

  test("without MONITOR honk does not wait to take the nick back: a live line that names it is no Mention", async () => {
    const { fake } = await start();
    await dropHoldingNick(fake);
    await rejoinedAndLeft(fake);
    // A read marker: the screen checks again whether a line after it is for you. The
    // unread line it covers going read shows that honk has it.
    fake.say("alice", "#honk", "no mention here");
    await until(() => buffer("net", "#honk")!.unread === 1);
    const marker = Date.now() + 100;
    fake.setReadMarker("#honk", marker);
    await until(() => buffer("net", "#honk")!.unread === 0);
    await until(() => Date.now() > marker);
    fake.say("alice", "#honk", "goose: still there?");
    await until(() => buffer("net", "#honk")!.unread > 0);
    expect(buffer("net", "#honk")!.hasMention).toBe(false);
    expect(rows()).toEqual([]);
  });
});

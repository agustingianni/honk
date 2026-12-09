/**
 * honk against fakeircd, writing a real logs.db. Each test checks the rows, and the
 * full-text index with FTS5's own integrity check.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "../irc/manager.ts";
import type { SessionOptions } from "../irc/protocol/index.ts";
import { DEFAULT_LIMITS } from "../irc/protocol/stream.ts";
import { STATUS_BUFFER } from "../irc/names.ts";
import type { Casemapping } from "../irc/protocol/casemapping.ts";
import { nickColor } from "../theme.ts";
import { modeSegments } from "../ui/modeLine.ts";
import { DEFAULT_LOG_SETTINGS, type Log, openLog } from "./log.ts";
import { storedMessages } from "./scrollback.ts";
import { BACKFILL_SINCE } from "./backfill.ts";
import { timestampParam } from "../irc/protocol/message.ts";
import { tempDir } from "../testTempDir.ts";

/** How long a test waits for History after a reconnect. */
const HISTORY_WAIT_MS = 5000;
// Longer than a few HISTORY_WAIT_MS waits, so a slow wait fails in `until` with its own
// message, and stops polling before afterEach removes the Log file.
setDefaultTimeout(3 * HISTORY_WAIT_MS);

let irc: FakeIrcd | undefined;
let m: IrcManager | undefined;
let log: Log | undefined;

afterEach(async () => {
  m?.disconnectAll();
  log?.close();
  await irc?.stop();
  irc = m = log = undefined;
});

interface Row {
  buffer: string;
  kind: string;
  nick: string;
  subject: string | null;
  text: string;
  msgid: string | null;
  ts_server: number;
  self: number;
  mention: number;
  redacted_by: string | null;
}

async function connect(
  opts: {
    withhold?: string[];
    /** A server from before IRCv3: no caps, no tags, no History. */
    noCaps?: boolean;
    casemapping?: Casemapping;
    channel?: string;
    /** Writes to the Log before honk connects, as a past run did. */
    seed?: (log: Log) => void;
    protocol?: Partial<SessionOptions>;
    /** The DMs open when the last run quit. */
    openDms?: string[];
    /** Act as a bouncer such as soju, with this BOUNCER_NETID. */
    bouncerNetId?: string;
    /** Runs after the server is added and before it connects, at every start(). */
    beforeConnect?: (manager: IrcManager) => void;
    /** CHANMODES in the server's 005. */
    chanmodes?: string;
    /** The Server's `logExclude`. */
    logExclude?: string[];
    /** Start the backfill (backfill.ts) as soon as the connection is ready. Off: it waits 15 s. */
    backfill?: boolean;
    /** Runs on the server before honk first connects, such as to give it History. */
    serverSetup?: (fake: FakeIrcd) => void;
    /** How long you read a buffer before honk marks it read. See MARK_READ_DELAY_MS. */
    markReadDelayMs?: number;
  } = {},
) {
  irc = await FakeIrcd.start({ casemapping: opts.casemapping ?? "ascii" });
  for (const cap of opts.withhold ?? []) irc.withheldCaps.add(cap);
  irc.rejectCap = opts.noCaps ?? false;
  irc.bouncerNetId = opts.bouncerNetId ?? null;
  irc.chanmodes = opts.chanmodes ?? null;
  opts.serverSetup?.(irc);
  const path = join(tempDir("logging"), "logs.db");
  const channel = opts.channel ?? "#honk";
  const port = irc.port;
  /**
   * Starts honk on the Log at `path`, with the DMs `openDms` open from the last run,
   * connects, and waits for the join. With `connect` false, it stops before connecting.
   */
  const start = async (openDms: readonly string[] = [], { connect = true } = {}) => {
    log = openLog(path, DEFAULT_LOG_SETTINGS).log!;
    const manager = new IrcManager({
      log,
      protocol: opts.protocol,
      ...(opts.backfill && { backfillAfterMs: 0 }),
      ...(opts.markReadDelayMs !== undefined && { markReadDelayMs: opts.markReadDelayMs }),
    });
    m = manager;
    manager.addServer({
      id: "net",
      name: "net",
      host: "127.0.0.1",
      port,
      tls: false,
      nick: "goose",
      channels: [channel],
      autoConnect: false,
      logExclude: opts.logExclude,
    }, openDms);
    opts.beforeConnect?.(manager);
    if (!connect) return manager;
    await manager.connectServer("net");
    await until(() => server().buffers[channel]?.users.some((u) => u.nick === "goose") === true);
    manager.setActive("net", channel);
    return manager;
  };
  const server = () => m!.getSnapshot().servers.find((s) => s.id === "net")!;
  if (opts.seed) {
    const seeding = openLog(path, DEFAULT_LOG_SETTINGS).log!;
    opts.seed(seeding);
    seeding.close();
  }
  const manager = await start(opts.openDms);

  const query = <T>(sql: string): T[] => {
    log!.flush();
    const db = new Database(path, { readonly: true });
    try {
      return db.query(sql).all() as T[];
    } finally {
      db.close();
    }
  };
  const rows = () =>
    query<Row>(
      `SELECT b.display AS buffer, m.kind, m.nick, m.subject, m.text, m.msgid, m.ts_server,
              m.self, m.mention, m.redacted_by
       FROM message m JOIN buffer b ON b.id = m.buffer_id ORDER BY m.ts, m.id`,
    );
  const texts = (kind = "message") => rows().filter((r) => r.kind === kind).map((r) => r.text);
  const checkIndex = () => {
    log!.flush();
    const db = new Database(path);
    try {
      db.run("INSERT INTO message_fts (message_fts) VALUES ('integrity-check')");
    } finally {
      db.close();
    }
  };
  const search = (word: string) =>
    query<{ text: string }>(
      `SELECT m.text FROM message_fts JOIN message m ON m.id = message_fts.rowid
       WHERE message_fts MATCH '"${word}"'`,
    ).map((r) => r.text);
  return { fake: irc, manager, server, query, rows, texts, checkIndex, search, start };
}

/** Quits honk after it synced up to now, as at the end of a run. See logSync.ts. */
function quitSynced() {
  log!.setSyncMarker("net", Date.now());
  m!.disconnectAll();
  log!.close();
}

/** A time tag in the whole second `s` seconds after a fixed start. */
/** A time from a broken server clock. */
const YEAR_2099 = Date.parse("2099-01-01T00:00:00Z");
const at = (s: number, ms = 0) => new Date(Date.parse("2026-11-27T21:35:00Z") + s * 1000 + ms).toISOString();

test("live lines, Events, and your line with its Echo each enter the Log once", async () => {
  const { fake, manager, rows, texts, checkIndex } = await connect();
  fake.say("alice", "#honk", "hello goose");
  await until(() => texts().includes("hello goose"));
  manager.handleInput("hi all");
  await until(() => texts().includes("hi all"));
  fake.part("bob", "#honk", "bye");
  fake.renick("carol", "caroline");
  await until(() => rows().some((r) => r.kind === "nick"));

  const all = rows();
  expect(all.map((r) => [r.kind, r.nick, r.text])).toEqual([
    ["join", "goose", ""],
    ["message", "alice", "hello goose"],
    ["message", "goose", "hi all"],
    ["part", "bob", "bye"],
    ["nick", "carol", ""],
  ]);
  expect(all.every((r) => r.buffer === "#honk")).toBe(true);
  expect(all[1]).toMatchObject({ mention: 1, self: 0, ts_server: 1 });
  // The Echo gave your line the server's msgid and time.
  expect(all[2]).toMatchObject({ self: 1, ts_server: 1 });
  expect(all[2]!.msgid).toStartWith("m");
  expect(all[4]!.subject).toBe("caroline");
  checkIndex();
});

test("a mode change shows in its channel, enters the Log as an Event, and reads the same after a restart", async () => {
  const { fake, rows, start } = await connect();
  fake.sendRaw(":ChanServ!s@services MODE #honk +o $NICK");
  await until(() => rows().some((r) => r.kind === "mode"));
  expect(rows().find((r) => r.kind === "mode")).toMatchObject({ buffer: "#honk", nick: "ChanServ", text: "+o goose", self: 0 });
  const onScreen = () => m!.getSnapshot().servers[0]!.buffers["#honk"]!.messages.map((x) => x.text);
  expect(onScreen()).toContain("ChanServ sets +o goose");

  quitSynced();
  await start();
  await until(() => onScreen().includes("ChanServ sets +o goose"));
  expect(onScreen().filter((t) => t === "ChanServ sets +o goose")).toHaveLength(1);
});

/** libera's 005 PREFIX and CHANMODES: +f takes an argument, which the RFC defaults don't know. */
const LIBERA_MODES = { prefix: "(ov)@+", chanmodes: "eIbq,k,flj,CFLMPQScgimnprstuz" };

test("the server's PREFIX and CHANMODES are kept in the Log, and read its mode lines at the next start before honk connects", async () => {
  const { fake, rows, query, server, start } = await connect({ chanmodes: LIBERA_MODES.chanmodes });
  fake.sendRaw(":ChanServ!s@services MODE #honk +fo #overflow bob");
  await until(() => rows().some((r) => r.kind === "mode"));
  const [mode] = query<{ id: number }>("SELECT id FROM message WHERE kind = 'mode'");

  quitSynced();
  await start([], { connect: false });
  expect(server().status).toBe("disconnected");
  expect(server().modeSyntax).toEqual(LIBERA_MODES);
  // The Context view of a search hit has it too, for a Server that is not in honk.
  const context = log!.context(mode!.id)!;
  expect(context.modeSyntax).toEqual(LIBERA_MODES);
  const line = storedMessages(context.buffer, context.lines).find((x) => x.modeChange)!;
  const colors = modeSegments(line.modeChange!.by, line.modeChange!.args, server().modeSyntax);
  // +f takes "#overflow" and +o takes "bob". The RFC defaults would give "#overflow" the +o.
  expect(colors.find((x) => x.text === "#overflow")?.fg).toBeUndefined();
  expect(colors.find((x) => x.text === "bob")?.fg).toBe(nickColor("bob"));
});

test("the mode syntax is kept even when the run logs no Line and moves no Sync marker", async () => {
  const { server, start } = await connect({ chanmodes: LIBERA_MODES.chanmodes, logExclude: ["#honk"], noCaps: true });
  m!.disconnectAll();
  log!.close();
  await start([], { connect: false });
  expect(server().modeSyntax).toEqual(LIBERA_MODES);
});

test("the mode syntax of the last connection stays through the next 001 until a 005 changes it", async () => {
  const { fake, server } = await connect({ chanmodes: LIBERA_MODES.chanmodes });
  expect(server().modeSyntax).toEqual(LIBERA_MODES);
  m!.disconnectAll();
  fake.sendIsupport = false;
  await m!.connectServer("net");
  await until(() => server().status === "connected");
  expect(server().modeSyntax).toEqual(LIBERA_MODES);
  fake.sendRaw(":irc.lab 005 $NICK CHANMODES=b,k,l,mnt :are supported by this server");
  await until(() => server().modeSyntax?.chanmodes === "b,k,l,mnt");
});

test("without echo-message, your line enters the Log when the delivery check confirms it", async () => {
  const { manager, rows, texts } = await connect({ withhold: ["echo-message"] });
  manager.handleInput("no echo here");
  await until(() => texts().includes("no echo here"));
  expect(rows().find((r) => r.text === "no echo here")).toMatchObject({
    self: 1,
    msgid: null,
    ts_server: 0,
  });
});

test("your /notice enters the Log once as a notice, with or without echo-message", async () => {
  for (const withhold of [[], ["echo-message"]]) {
    const { fake, manager, rows } = await connect({ withhold });
    fake.join("alice", "#honk");
    manager.handleInput("/notice #honk to the channel");
    manager.handleInput("/notice alice to alice");
    await until(() => rows().filter((r) => r.text.startsWith("to ")).length === 2);
    await fake.synced();
    expect(rows().filter((r) => r.text.startsWith("to ")).map((r) => [r.buffer, r.kind, r.nick, r.self])).toEqual([
      ["#honk", "notice", "goose", 1],
      ["alice", "notice", "goose", 1],
    ]);
    m!.disconnectAll();
    log!.close();
    await irc!.stop();
  }
});

test("your line whose Echo never came is not logged", async () => {
  const { fake, manager, server, texts } = await connect();
  fake.holdEchoes = true;
  manager.handleInput("lost in the void");
  await until(() => fake.heldEchoCount === 1);
  // The PONG after it came back; the line still waits for its Echo.
  await until(() =>
    server().buffers["#honk"]!.messages.some((x) => x.text === "lost in the void" && !x.delivery),
  );
  fake.drop();
  await until(() => server().status !== "connected");
  expect(texts()).not.toContain("lost in the void");
});

test("a DM is its own Buffer, and only a line in it that names you is a Mention (#707)", async () => {
  const { fake, rows } = await connect();
  fake.say("alice", "goose", "psst");
  fake.say("alice", "goose", "goose: are you there?");
  await until(() => rows().some((r) => r.text === "goose: are you there?"));
  expect(rows().find((r) => r.text === "psst")).toMatchObject({ buffer: "alice", mention: 0 });
  expect(rows().find((r) => r.text === "goose: are you there?")).toMatchObject({ buffer: "alice", mention: 1 });
});

test("your IDENTIFY to NickServ enters the Log with its password hidden, and search can't find it", async () => {
  const { fake, manager, rows, search } = await connect();
  fake.join("NickServ", "#honk");
  manager.handleInput("/msg NickServ IDENTIFY goose hunter2");
  await until(() => rows().some((r) => r.buffer === "NickServ"));
  expect(rows().find((r) => r.buffer === "NickServ")).toMatchObject({ nick: "goose", self: 1, text: "IDENTIFY (hidden)" });
  expect(search("hunter2")).toEqual([]);
});

/**
 * Connects, types each of `inputs`, and waits until a Line of the NickServ DM is in the
 * Log. `mine` is your Lines in that Buffer, `logged` the texts the Log has for it.
 */
async function nickServ(inputs: string[], withhold: string[] = []) {
  const ctx = await connect({ withhold });
  ctx.fake.join("NickServ", "#honk");
  for (const input of inputs) ctx.manager.handleInput(input);
  await until(() => ctx.rows().some((r) => r.buffer === "NickServ"));
  const mine = () => ctx.server().buffers["NickServ"]!.messages.filter((x) => x.isSelf);
  const logged = () => ctx.rows().filter((r) => r.buffer === "NickServ").map((r) => r.text);
  return { ...ctx, mine, logged };
}

test.each([
  ["with its Echo", []],
  ["with no Echo", ["echo-message"]],
])("your IDENTIFY to NickServ shows with its password hidden, as the Log keeps it, %s (#427)", async (_, withhold) => {
  const { mine, logged } = await nickServ(["/msg NickServ IDENTIFY goose hunter2"], withhold);
  expect(mine().map((x) => x.text)).toEqual(["IDENTIFY (hidden)"]);
  expect(logged()).toEqual(["IDENTIFY (hidden)"]);
});

test("your REGISTER typed in the NickServ DM shows with its password hidden (#427)", async () => {
  const { mine, logged } = await nickServ(["/query NickServ", "REGISTER s3cretpassword you@example.com"]);
  expect(mine().map((x) => x.text)).toEqual(["REGISTER (hidden)"]);
  expect(logged()).toEqual(["REGISTER (hidden)"]);
});

test("your IDENTIFY sent from your other IRC client shows with its password hidden (#427)", async () => {
  const { fake, server, rows } = await connect();
  fake.sendRaw(":goose!g@h PRIVMSG NickServ :IDENTIFY goose hunter2");
  await until(() => rows().some((r) => r.buffer === "NickServ"));
  expect(server().buffers["NickServ"]!.messages.map((x) => x.text)).toEqual(["IDENTIFY (hidden)"]);
});

test("the History copy of your hidden IDENTIFY is a Replay, and gives it its msgid (#427)", async () => {
  const { fake, server, mine } = await nickServ(["/msg NickServ IDENTIFY goose hunter2"], ["echo-message"]);
  const time = new Date(mine()[0]!.timestamp).toISOString();
  fake.sendRaw(":fake.irc BATCH +h chathistory NickServ");
  fake.sendRaw(`@batch=h;msgid=id1;time=${time} :goose!g@h PRIVMSG NickServ :IDENTIFY goose hunter2`);
  fake.sendRaw(":fake.irc BATCH -h");
  fake.say("NickServ", "goose", "after");
  await until(() => server().buffers["NickServ"]!.messages.some((x) => x.text === "after"));
  expect(mine().map((x) => [x.text, x.msgid])).toEqual([["IDENTIFY (hidden)", "id1"]]);
});

test("two identical lines in one second stay two after a Replay without msgids", async () => {
  const { fake, texts, checkIndex } = await connect({ withhold: ["message-tags"] });
  fake.sendRaw(`@time=${at(7, 100)} :alice!a@h PRIVMSG #honk :lol`);
  fake.sendRaw(`@time=${at(7, 600)} :alice!a@h PRIVMSG #honk :lol`);
  await until(() => texts().length === 2);
  // soju's file store plays them back cut to the second, with one new line.
  fake.sendRaw(":fake.irc BATCH +r1 chathistory #honk");
  fake.sendRaw(`@batch=r1;time=${at(7)} :alice!a@h PRIVMSG #honk :lol`);
  fake.sendRaw(`@batch=r1;time=${at(7)} :alice!a@h PRIVMSG #honk :lol`);
  fake.sendRaw(`@batch=r1;time=${at(8)} :bob!b@h PRIVMSG #honk :new`);
  fake.sendRaw(":fake.irc BATCH -r1");
  await until(() => texts().includes("new"));
  expect(texts()).toEqual(["lol", "lol", "new"]);
  checkIndex();
});

test("a Replay with a msgid gives it to the line logged without one", async () => {
  const { fake, rows, texts } = await connect();
  fake.sendRaw(`@time=${at(7, 412)} :alice!a@h PRIVMSG #honk :hi`);
  await until(() => texts().includes("hi"));
  fake.sendRaw(":fake.irc BATCH +r1 chathistory #honk");
  fake.sendRaw(`@batch=r1;time=${at(7, 412)};msgid=AB12 :alice!a@h PRIVMSG #honk :hi`);
  fake.sendRaw(":fake.irc BATCH -r1");
  await until(() => rows().some((r) => r.msgid === "AB12"));
  expect(texts()).toEqual(["hi"]);
});

test("without draft/multiline, each line of the fallback is its own Line, and the first has the msgid", async () => {
  const { fake, rows } = await connect({ withhold: ["draft/multiline"] });
  fake.sendRaw(`@msgid=ml1;time=${at(9)} :alice!a@h PRIVMSG #honk :how is`);
  fake.sendRaw(`@time=${at(9)} :alice!a@h PRIVMSG #honk :everyone?`);
  await until(() => rows().some((r) => r.text === "everyone?"));
  expect(rows().filter((r) => r.kind === "message").map((r) => [r.text, r.msgid])).toEqual([
    ["how is", "ml1"],
    ["everyone?", null],
  ]);
});

test("a draft/multiline batch is one Line with the BATCH msgid, and search finds words across its parts", async () => {
  const { fake, rows, search, checkIndex } = await connect();
  fake.sendRaw(`@msgid=ml2;time=${at(10)} :alice!a@h BATCH +m draft/multiline #honk`);
  fake.sendRaw(`@batch=m :alice!a@h PRIVMSG #honk :first part`);
  fake.sendRaw(`@batch=m :alice!a@h PRIVMSG #honk :second`);
  fake.sendRaw(`@batch=m;draft/multiline-concat :alice!a@h PRIVMSG #honk :half`);
  fake.sendRaw(":fake.irc BATCH -m");
  fake.say("bob", "#honk", "after");
  await until(() => rows().some((r) => r.text === "after"));
  const message = rows().filter((r) => r.kind === "message" && r.nick === "alice");
  expect(message.map((r) => [r.text, r.msgid, r.ts_server])).toEqual([["first part\nsecondhalf", "ml2", 1]]);
  expect(search("secondhalf")).toEqual(["first part\nsecondhalf"]);
  // Words across a part: the "\n" between them is a space in the index.
  expect(search("part secondhalf")).toHaveLength(1);
  checkIndex();
});

test("a draft/multiline batch honk cut short keeps every line, and leaves its msgid to the whole message", async () => {
  // honk closes a batch after 2 lines, as if the server sent too many.
  const limits = { ...DEFAULT_LIMITS, maxLines: 2 };
  const { fake, rows } = await connect({ protocol: { limits } });
  fake.sendRaw(`@msgid=ml5;time=${at(13)} :alice!a@h BATCH +m draft/multiline #honk`);
  for (const part of ["one", "two", "three", "four"]) fake.sendRaw(`@batch=m :alice!a@h PRIVMSG #honk :${part}`);
  fake.sendRaw(":fake.irc BATCH -m");
  fake.say("bob", "#honk", "after");
  await until(() => rows().some((r) => r.text === "after"));
  expect(rows().filter((r) => r.nick === "alice").map((r) => [r.text, r.msgid])).toEqual([
    ["one\ntwo\nthree", null],
    ["four", null],
  ]);
});

test("a draft/multiline batch in History is one Line", async () => {
  const { fake, rows, checkIndex } = await connect();
  fake.sendRaw(":fake.irc BATCH +h chathistory #honk");
  fake.sendRaw(`@batch=h;msgid=ml3;time=${at(11)} :alice!a@h BATCH +m draft/multiline #honk`);
  fake.sendRaw("@batch=m :alice!a@h PRIVMSG #honk :one");
  fake.sendRaw("@batch=m :alice!a@h PRIVMSG #honk :two");
  fake.sendRaw("@batch=h BATCH -m");
  fake.sendRaw(`@batch=h;msgid=x4;time=${at(12)} :bob!b@h PRIVMSG #honk :next`);
  fake.sendRaw(":fake.irc BATCH -h");
  await until(() => rows().some((r) => r.text === "next"));
  expect(rows().filter((r) => r.kind === "message").map((r) => [r.text, r.msgid])).toEqual([
    ["one\ntwo", "ml3"],
    ["next", "x4"],
  ]);
  checkIndex();
});

test("a redacted line stays, marked, and search no longer finds it", async () => {
  const { fake, rows, search, checkIndex } = await connect();
  fake.say("alice", "#honk", "my password is hunter2");
  await until(() => rows().some((r) => r.text.includes("hunter2")));
  expect(search("hunter2")).toHaveLength(1);
  const msgid = rows().find((r) => r.text.includes("hunter2"))!.msgid!;
  fake.sendRaw(`:alice!a@h REDACT #honk ${msgid} :oops`);
  await until(() => rows().some((r) => r.redacted_by === "alice"));
  expect(search("hunter2")).toEqual([]);
  checkIndex();
});

test("on an rfc1459 server, #foo[ and #FOO{ are one Buffer in the Log", async () => {
  const { fake, query } = await connect({ casemapping: "rfc1459", channel: "#foo[" });
  fake.sendRaw(":alice!a@h PRIVMSG #FOO{ :hello");
  await until(() => query("SELECT 1 FROM message WHERE text = 'hello'").length === 1);
  expect(query("SELECT name FROM buffer")).toEqual([{ name: "#foo{" }]);
});

test("after a reconnect, honk asks for the History the Log misses and stores and shows it once", async () => {
  const { fake, manager, server, texts, checkIndex } = await connect();
  fake.say("alice", "#honk", "before");
  await until(() => texts().includes("before"));
  // As if this connection had synced up to now. See logSync.ts.
  log!.setSyncMarker("net", Date.now());
  // 60 lines while away: more than the 50 the screen asks for on join.
  await whileAway(manager, () => {
    for (let i = 1; i <= 60; i++) fake.say("alice", "#honk", `away ${i}`);
  });
  await until(() => texts().includes("away 1"), HISTORY_WAIT_MS);

  // Each line once. fakeircd gives many of them the same millisecond, so the order of
  // those depends on which request stored them first.
  const away = texts().filter((t) => t.startsWith("away "));
  expect(away.toSorted()).toEqual(Array.from({ length: 60 }, (_, i) => `away ${i + 1}`).toSorted());
  expect(texts().filter((t) => t === "before")).toHaveLength(1);
  // The Log's own requests reached the screen too, so it has no hole.
  const onScreen = shown(server().buffers["#honk"]!.messages);
  expect(onScreen.filter((t) => t.startsWith("away ")).toSorted()).toEqual(away.toSorted());
  checkIndex();
});

test("without labeled-response, a /history with no reply during a fill leaves the fill to page on (#194)", async () => {
  // Pages of 20 lines: the 60 Lines while away take a LATEST and several fill pages.
  const { fake, manager, server } = await connect({
    withhold: ["labeled-response"],
    serverSetup: (f) => {
      f.chathistoryLimit = 20;
    },
  });
  const onScreen = () => shown(server().buffers["#honk"]!.messages);
  fake.say("alice", "#honk", "before");
  await until(() => onScreen().includes("before"));
  log!.setSyncMarker("net", Date.now());
  await whileAway(manager, async () => {
    // Each in its own millisecond, so each fill page starts after the last one.
    for (let i = 1; i <= 60; i++) {
      fake.say("alice", "#honk", `away ${i}`);
      await Bun.sleep(2);
    }
    fake.holdHistoryIn.add("#honk");
  });
  const asked = (sub: string) => fake.received.filter((l) => l.command === "CHATHISTORY" && l.params[0] === sub).length;
  // The first LATEST was on the first connect. The first fill page waits.
  await until(() => asked("LATEST") === 2, HISTORY_WAIT_MS);
  fake.releaseHistory();
  fake.holdHistoryIn.add("#honk");
  await until(() => asked("AFTER") === 1, HISTORY_WAIT_MS);
  // A /history while the fill runs. The server never answers it, so its request stays
  // in front of the next fill page.
  manager.handleInput("/history 5");
  await until(() => asked("BEFORE") === 1);
  fake.ignoreHistory.add("BEFORE");
  fake.releaseHistory();
  await until(() => onScreen().filter((t) => t.startsWith("away ")).length === 60, HISTORY_WAIT_MS);
  expect(asked("AFTER")).toBeGreaterThan(1);
  expect(onScreen()[0]).toBe("before");
});

test("a History batch honk cut short on a limit still gets its gap filled", async () => {
  // Every History batch is closed after 21 lines, as if the server sent too many.
  const limits = { ...DEFAULT_LIMITS, maxLines: 20 };
  const { fake, manager, texts } = await connect({ protocol: { limits } });
  log!.setSyncMarker("net", Date.now());
  await whileAway(manager, async () => {
    for (let i = 1; i <= 60; i++) {
      fake.say("alice", "#honk", `away ${i}`);
      await Bun.sleep(2);
    }
  });
  await until(() => texts().filter((t) => t.startsWith("away ")).length === 60, HISTORY_WAIT_MS);
});

test("after a reconnect, Lines in the same millisecond as the Sync marker are filled too", async () => {
  const { fake, manager, texts } = await connect();
  await whileAway(manager, () => {
    for (let i = 1; i <= 60; i++) fake.say("alice", "#honk", `away ${i}`);
    // The marker has the time of "away 11", the oldest Line of the screen's 50. Lines
    // of that same millisecond before it are not in that batch.
    log!.setSyncMarker("net", fake.storedTime("away 11")!);
  });
  await until(() => texts().includes("away 1"), HISTORY_WAIT_MS);
  expect(texts().filter((t) => t.startsWith("away "))).toHaveLength(60);
});

test("after a reconnect, a channel with a few Lines while away gets them with no fill", async () => {
  const { fake, manager, texts } = await connect();
  fake.say("alice", "#honk", "before");
  await until(() => texts().includes("before"));
  log!.setSyncMarker("net", Date.now());
  await whileAway(manager, () => {
    for (let i = 1; i <= 3; i++) fake.say("alice", "#honk", `away ${i}`);
  });
  await until(() => texts().includes("away 3"), HISTORY_WAIT_MS);
  const fills = fake.received.filter((l) => l.command === "CHATHISTORY" && l.params[0] === "AFTER");
  expect(fills).toEqual([]);
  expect(texts().filter((t) => t.startsWith("away ")).toSorted()).toEqual(["away 1", "away 2", "away 3"]);
});

test("a fill page that ends inside a millisecond does not skip the rest of it", async () => {
  const { fake, manager, texts } = await connect();
  fake.say("alice", "#honk", "before");
  await until(() => texts().includes("before"));
  const marker = Date.now();
  log!.setSyncMarker("net", marker);
  await whileAway(manager, () => {
    // away 1..89, then away 90..110 in one millisecond, then away 111..160. The screen's
    // 50 are 111..160; the first fill page ("before" and away 1..99) ends inside that
    // millisecond, and the page after it must bring away 100..110.
    const timeOf = (i: number) => marker + 1000 + (i < 90 ? 0 : i <= 110 ? 1 : 2);
    for (let i = 1; i <= 160; i++) {
      fake.now = () => timeOf(i);
      fake.say("alice", "#honk", `away ${i}`);
    }
    // Your JOIN on the reconnect comes after them in time too.
    fake.now = () => timeOf(160) + 1;
  });
  await until(() => texts().includes("away 105"), HISTORY_WAIT_MS);
  const away = texts().filter((t) => t.startsWith("away "));
  expect(away.toSorted()).toEqual(Array.from({ length: 160 }, (_, i) => `away ${i + 1}`).toSorted());
});

test("a server without IRCv3: every live Line is logged with honk's time, and no History is asked", async () => {
  const { fake, rows, texts } = await connect({ noCaps: true });
  fake.say("alice", "#honk", "plain old irc");
  fake.say("alice", "#honk", "plain old irc");
  await until(() => texts().length === 2);
  expect(rows().filter((r) => r.kind === "message").map((r) => [r.msgid, r.ts_server])).toEqual([
    [null, 0],
    [null, 0],
  ]);
  expect(fake.received.some((l) => l.command === "CHATHISTORY")).toBe(false);
});

test("an Echo with changed text: the Log keeps the server's text", async () => {
  const { fake, manager, rows, texts } = await connect();
  // The channel strips colors (+c), so the server echoes the line without them.
  fake.holdEchoes = true;
  manager.handleInput("\x0304red alert");
  await until(() => fake.heldEchoCount === 1);
  fake.sendRaw(`@msgid=e1;time=${new Date().toISOString()} :goose!g@h PRIVMSG #honk :red alert`);
  await until(() => texts().length === 1);
  expect(rows().filter((r) => r.kind === "message")).toMatchObject([
    { text: "red alert", msgid: "e1", self: 1 },
  ]);
});

test("a notice to you goes in the DM with its sender; one from the server stays out", async () => {
  const { fake, rows } = await connect();
  fake.sendRaw(":NickServ!services@services.fake NOTICE $NICK :You are now identified");
  fake.sendRaw(":fake.irc NOTICE $NICK :*** Server restarting soon");
  fake.say("alice", "#honk", "after");
  await until(() => rows().some((r) => r.text === "after"));
  expect(rows().filter((r) => r.kind === "notice")).toMatchObject([
    { buffer: "NickServ", nick: "NickServ", text: "You are now identified", mention: 0 },
  ]);
});

test("a REDACT inside a History batch deletes a Line of the same batch on screen too, and it is not unread", async () => {
  const { fake, manager, server, rows } = await connect();
  manager.setActive("net", STATUS_BUFFER);
  // Your read marker is before both Lines, so each would count as unread.
  fake.sendRaw(`@time=${at(0)} :goose!g@h MARKREAD #honk timestamp=${at(0)}`);
  fake.sendRaw(":fake.irc BATCH +r1 chathistory #honk");
  fake.sendRaw(`@batch=r1;time=${at(1)};msgid=h1 :alice!a@h PRIVMSG #honk :goose: my token is 42`);
  fake.sendRaw(`@batch=r1;time=${at(2)};msgid=h3 :bob!b@h PRIVMSG #honk :plain line`);
  fake.sendRaw(`@batch=r1;time=${at(3)};msgid=h2 :alice!a@h REDACT #honk h1`);
  fake.sendRaw(":fake.irc BATCH -r1");
  await until(() => rows().some((r) => r.msgid === "h3"));
  const buf = server().buffers["#honk"]!;
  expect(buf.messages.filter((x) => x.isHistory).map((x) => [x.from, x.text, x.isMention ?? false])).toEqual([
    ["alice", "[message deleted by alice]", false],
    ["bob", "plain line", false],
  ]);
  expect([buf.unread, buf.hasMention]).toEqual([1, false]);
  expect(rows().find((r) => r.msgid === "h1")?.redacted_by).toBe("alice");
});

test("a REDACT that comes before its Line, in an earlier batch, still deletes it on screen and in the Log", async () => {
  const { fake, server, rows, search } = await connect();
  // The newest page holds the REDACT; the page with the Line comes after it.
  fake.sendRaw(":fake.irc BATCH +r1 chathistory #honk");
  fake.sendRaw(`@batch=r1;time=${at(5)};msgid=h2 :alice!a@h REDACT #honk h1`);
  fake.sendRaw(":fake.irc BATCH -r1");
  fake.sendRaw(":fake.irc BATCH +r2 chathistory #honk");
  fake.sendRaw(`@batch=r2;time=${at(1)};msgid=h1 :alice!a@h PRIVMSG #honk :my token is 42`);
  fake.sendRaw(":fake.irc BATCH -r2");
  await until(() => rows().some((r) => r.msgid === "h1"));
  expect(server().buffers["#honk"]!.messages.find((x) => x.msgid === "h1")?.text).toBe("[message deleted by alice]");
  expect(rows().find((r) => r.msgid === "h1")?.redacted_by).toBe("alice");
  expect(search("token")).toEqual([]);
});

test("a live REDACT while the History batch with its Line is still open deletes it on screen and in the Log", async () => {
  const { fake, server, rows } = await connect();
  fake.sendRaw(":fake.irc BATCH +r1 chathistory #honk");
  fake.sendRaw(`@batch=r1;time=${at(1)};msgid=h1 :alice!a@h PRIVMSG #honk :my token is 42`);
  fake.sendRaw(":alice!a@h REDACT #honk h1");
  fake.sendRaw(":fake.irc BATCH -r1");
  await until(() => rows().some((r) => r.msgid === "h1"));
  expect(server().buffers["#honk"]!.messages.find((x) => x.msgid === "h1")?.text).toBe("[message deleted by alice]");
  expect(rows().find((r) => r.msgid === "h1")?.redacted_by).toBe("alice");
});

test("a REDACT inside a History batch marks a Line of the same batch", async () => {
  const { fake, rows, search } = await connect();
  fake.sendRaw(":fake.irc BATCH +r1 chathistory #honk");
  fake.sendRaw(`@batch=r1;time=${at(1)};msgid=h1 :alice!a@h PRIVMSG #honk :secret token`);
  fake.sendRaw(`@batch=r1;time=${at(2)};msgid=h2 :alice!a@h REDACT #honk h1`);
  fake.sendRaw(":fake.irc BATCH -r1");
  await until(() => rows().some((r) => r.msgid === "h1"));
  expect(rows().find((r) => r.msgid === "h1")?.redacted_by).toBe("alice");
  expect(search("token")).toEqual([]);
});



const honk = { name: "#honk", kind: "channel" } as const;

/** The texts of the Chat lines in a Buffer on screen. */
const shown = (messages: { kind: string; text: string }[]) =>
  messages.filter((x) => x.kind === "message").map((x) => x.text);

test("a Buffer opens with its last 200 Lines from the Log, and loadOlder pages back", async () => {
  const start = Date.parse("2026-11-01T10:00:00Z");
  const { manager, server } = await connect({
    noCaps: true,
    seed: (seeding) => {
      for (let i = 1; i <= 250; i++) {
        const line = { kind: "message" as const, nick: "alice", text: `old ${i}`, timeFromServer: true };
        seeding.add("net", honk, { ...line, time: start + i * 1000 });
      }
      seeding.add("net", honk, {
        kind: "message", nick: "bob", text: "oops", time: start + 300_000, timeFromServer: true, msgid: "x1",
      });
      seeding.redact("net", "x1", "bob", start + 301_000);
    },
  });
  const messages = () => server().buffers["#honk"]!.messages;
  const first = shown(messages());
  expect(first).toHaveLength(200);
  expect(first[0]).toBe("old 52");
  expect(first.slice(-2)).toEqual(["old 250", "[message deleted by bob]"]);

  expect(manager.loadOlder("net", "#HONK")).toBe(51);
  await Promise.resolve();
  expect(shown(messages()).slice(0, 2)).toEqual(["old 1", "old 2"]);
  expect(shown(messages())).toHaveLength(251);
  expect(manager.loadOlder("net", "#honk")).toBe(0);
});

test("with a Sync marker, a Buffer with Lines in the Log asks only for the History after it", async () => {
  const marker = Date.parse("2026-11-27T21:00:00Z");
  const { fake, manager } = await connect({
    seed: (seeding) => {
      seeding.add("net", honk, {
        kind: "message", nick: "alice", text: "earlier", time: marker - 60_000, timeFromServer: true,
      });
      seeding.setSyncMarker("net", marker);
    },
  });
  const request = (target: string) =>
    fake.received.find((l) => l.command === "CHATHISTORY" && l.params[1] === target)?.params;
  await until(() => request("#honk") !== undefined);
  expect(request("#honk")).toEqual(["LATEST", "#honk", "timestamp=2026-11-27T20:59:55.000Z", "50"]);
  // The Log has nothing of #new, so the marker says nothing about it.
  manager.handleInput("/join #new");
  await until(() => request("#new") !== undefined);
  expect(request("#new")).toEqual(["LATEST", "#new", "*", "50"]);
});

test("after a restart, the screen shows the Log and then the History it missed, each Line once", async () => {
  const { fake, texts, start } = await connect();
  fake.say("alice", "#honk", "before");
  await until(() => texts().includes("before"));
  quitSynced();
  // 60 lines while honk is closed: more than the 50 the screen asks for on join.
  for (let i = 1; i <= 60; i++) fake.say("alice", "#honk", `away ${i}`);
  await start();
  const onScreen = () => shown(m!.getSnapshot().servers[0]!.buffers["#honk"]!.messages);
  await until(() => onScreen().includes("away 1"), HISTORY_WAIT_MS);

  expect(onScreen().filter((t) => t === "before")).toHaveLength(1);
  const away = onScreen().filter((t) => t.startsWith("away "));
  expect(away.toSorted()).toEqual(Array.from({ length: 60 }, (_, i) => `away ${i + 1}`).toSorted());
  expect(onScreen()[0]).toBe("before");
});

test("after a run that quit before it wrote a Sync marker, a restart still fills the History it missed", async () => {
  const { fake, texts, query, start } = await connect();
  fake.say("alice", "#honk", "before");
  await until(() => texts().includes("before"));
  // The run quits within SETTLE_MS, so no marker is written. See logSync.ts.
  m!.disconnectAll();
  expect(query("SELECT synced_until FROM network")).toEqual([{ synced_until: null }]);
  log!.close();
  // 60 lines while honk is closed: more than the 50 the screen asks for on join.
  for (let i = 1; i <= 60; i++) fake.say("alice", "#honk", `away ${i}`);
  await start();
  await until(() => texts().includes("away 1"), HISTORY_WAIT_MS);
  const away = texts().filter((t) => t.startsWith("away "));
  expect(away.toSorted()).toEqual(Array.from({ length: 60 }, (_, i) => `away ${i + 1}`).toSorted());
});

test("loadOlder above a Line not from the Log keeps the Log's Lines of the same time", async () => {
  const t = Date.parse("2026-11-27T21:35:07Z");
  
  const { fake, manager, server } = await connect({
    seed: (seeding) => {
      for (const [text, msgid] of [["x", "seed1"], ["y", "seed2"]]) {
        seeding.add("net", honk, { kind: "message", nick: "alice", text: text!, msgid, time: t, timeFromServer: true });
      }
    },
  });
  manager.handleInput("/clear");
  // A live Line in the same second as the Log's Lines. It enters the Log too.
  fake.sendRaw(`@msgid=live3;time=${new Date(t).toISOString()} :alice!a@h PRIVMSG #honk :z`);
  const messages = () => server().buffers["#honk"]!.messages;
  await until(() => shown(messages()).includes("z"));
  expect(manager.loadOlder("net", "#honk")).toBe(2);
  await Promise.resolve();
  expect(shown(messages())).toEqual(["x", "y", "z"]);
});

test("scrolling to the top of a channel you just joined shows your join once", async () => {
  const { manager, server, rows } = await connect();
  manager.handleInput("/join #new");
  await until(() => rows().some((r) => r.kind === "join" && r.self === 1 && r.buffer === "#new"));
  expect(manager.loadOlder("net", "#new")).toBe(0);
  await Promise.resolve();
  const joins = server().buffers["#new"]!.messages.filter((x) => x.kind === "join");
  expect(joins.map((x) => x.text)).toEqual(["You joined #new"]);
});

test("after a restart, the Log's rows of your own joins show no 'You joined', and honk's rejoin shows none either", async () => {
  const { fake, rows, start } = await connect();
  fake.say("alice", "#honk", "before");
  await until(() => rows().some((r) => r.text === "before"));
  quitSynced();
  await start();
  const onScreen = () => shown(m!.getSnapshot().servers[0]!.buffers["#honk"]!.messages);
  await until(() => onScreen().includes("before"));
  fake.say("alice", "#honk", "after");
  await until(() => onScreen().includes("after"));
  // The Log keeps every JOIN, so a History copy of one is a Replay.
  expect(rows().filter((r) => r.kind === "join" && r.self === 1).length).toBeGreaterThan(0);
  expect(onScreen()).toEqual(["before", "after"]);
});

test("a JOIN the server makes for you shows once, from the live line only, even when the server clock is behind or the case differs", async () => {
  const { fake, manager, server, rows } = await connect();
  const behind = new Date(Date.now() - 10_000).toISOString();
  fake.sendRaw(`@msgid=j1;time=${behind} :goose!goose@fake.host JOIN #skew`);
  // The Buffer is #honk; the server writes the name in other case.
  fake.sendRaw(`@msgid=j2 :goose!goose@fake.host JOIN #HONK`);
  await until(() => rows().filter((r) => r.kind === "join" && r.self === 1).length === 3);
  for (const name of ["#skew", "#honk"]) {
    while (manager.loadOlder("net", name) > 0);
    await Promise.resolve();
    const joins = server().buffers[name]!.messages.filter((x) => x.kind === "join");
    expect(joins.map((x) => x.msgid ?? "live")).toEqual(name === "#skew" ? ["j1"] : ["j2"]);
  }
});

test("a Buffer holds at most 5000 Lines, and then is marked full", async () => {
  const start = Date.parse("2026-11-01T10:00:00Z");
  const { manager, server } = await connect({
    noCaps: true,
    seed: (seeding) => {
      for (let i = 1; i <= 5100; i++) {
        seeding.add("net", honk, {
          kind: "message", nick: "alice", text: `old ${i}`, time: start + i * 1000, timeFromServer: true,
        });
      }
    },
  });
  while (manager.loadOlder("net", "#honk") > 0);
  await Promise.resolve();
  const messages = server().buffers["#honk"]!.messages;
  expect(messages).toHaveLength(5000);
  expect(messages[0]!.text).toBe("old 101");
  expect(server().buffers["#honk"]!.scrollbackFull).toBe(true);
});

test("a DM sent while honk was closed enters the Log once after the next start, and opens with a badge", async () => {
  const { fake, rows, start } = await connect();
  quitSynced();
  fake.say("dave", "goose", "you there?");
  await start();
  const dm = () => m!.getSnapshot().servers[0]!.buffers["dave"];
  await until(() => dm()?.messages.some((x) => x.text === "you there?") === true, HISTORY_WAIT_MS);

  // It names nobody, so it is no Mention in the Log (#707), but a DM line is still for you.
  expect(rows().filter((r) => r.text === "you there?").map((r) => [r.buffer, r.mention])).toEqual([
    ["dave", 0],
  ]);
  expect(dm()!.hasMention).toBe(true);
});

test("a DM open as BOB when honk quit, that Bob wrote to while honk was closed, opens with a badge", async () => {
  const { fake, server, start } = await connect();
  quitSynced();
  // The server names him Bob: the DM open as BOB is the same one.
  fake.say("Bob", "goose", "you there?");
  await start(["BOB"]);
  const dm = () => server().buffers["BOB"];
  await until(() => dm()?.messages.some((x) => x.text === "you there?") === true, HISTORY_WAIT_MS);
  expect(dm()!.hasMention).toBe(true);
});

test("a quiet DM open when honk quit opens again with its Lines, its read marker and its History", async () => {
  const { fake, manager, server, start } = await connect();
  fake.say("erin", "goose", "hello");
  await until(() => server().buffers["erin"]?.messages.some((x) => x.text === "hello") === true);
  manager.openDm("net", "bob");
  const openDms = manager.openDms();
  expect(openDms).toEqual({ net: ["bob", "erin"] });
  quitSynced();

  await start(openDms.net);
  // Before any History: the Buffers come back with what the Log has.
  expect(server().bufferOrder).toEqual(["*status", "#honk", "bob", "erin"]);
  expect(shown(server().buffers["erin"]!.messages)).toEqual(["hello"]);
  const asked = (command: string, sub: string, target: string) =>
    fake.received.some((l) => l.command === command && l.params[0] === sub && l.params[1] === target);
  const markRead = (target: string) =>
    fake.received.some((l) => l.command === "MARKREAD" && l.params[0] === target && l.params.length === 1);
  await until(() => markRead("erin") && markRead("bob"), HISTORY_WAIT_MS);
  await until(() => asked("CHATHISTORY", "LATEST", "erin") && asked("CHATHISTORY", "LATEST", "bob"), HISTORY_WAIT_MS);
});

test("through a bouncer, a DM open when honk quit shows its Lines from the Log once 005 names the network", async () => {
  const time = Date.parse("2026-11-27T13:00:00Z");
  // On an ascii server "[" is not "{", but before 005 honk folds names as rfc1459 does.
  const { fake, server } = await connect({
    bouncerNetId: "7",
    openDms: ["erin[m]"],
    // A past run logged the DM under soju's network 7. The server keeps no History of
    // it, so only the Log can bring it back.
    seed: (seeding) => {
      seeding.setNetwork("net", { bouncerNetId: "7", casemapping: "ascii" });
      seeding.add("net", { name: "erin[m]", kind: "dm" }, {
        kind: "message", nick: "erin[m]", text: "hello", time, timeFromServer: true,
      });
      seeding.setSyncMarker("net", time + 60_000);
    },
  });
  await until(() => fake.received.some((l) => l.command === "CHATHISTORY" && l.params[1] === "erin[m]"), HISTORY_WAIT_MS);
  expect(shown(server().buffers["erin[m]"]!.messages)).toEqual(["hello"]);

  // Only once: a reconnect leaves it as it is.
  const targets = () => fake.received.filter((l) => l.command === "CHATHISTORY" && l.params[0] === "TARGETS").length;
  const before = targets();
  await whileAway(m!, () => {});
  // TARGETS comes after the MOTD, so after 005.
  await until(() => targets() > before, HISTORY_WAIT_MS);
  expect(shown(server().buffers["erin[m]"]!.messages)).toEqual(["hello"]);
});

test("a DM you clear before the connection is ready stays cleared", async () => {
  const time = Date.parse("2026-11-27T13:00:00Z");
  const { fake, server } = await connect({
    bouncerNetId: "7",
    openDms: ["erin"],
    seed: (seeding) => {
      seeding.setNetwork("net", { bouncerNetId: "7" });
      seeding.add("net", { name: "erin", kind: "dm" }, {
        kind: "message", nick: "erin", text: "hello", time, timeFromServer: true,
      });
      seeding.setSyncMarker("net", time + 60_000);
    },
    beforeConnect: (manager) => {
      manager.setActive("net", "erin");
      manager.handleInput("/clear");
    },
  });
  // The DM's History is asked after the connection is ready. A line sent after the
  // request comes after its reply, so once it shows, the reply was handled too.
  await until(() => fake.received.some((l) => l.command === "CHATHISTORY" && l.params[1] === "erin"), HISTORY_WAIT_MS);
  fake.say("frank", "goose", "later");
  await until(() => shown(server().buffers["frank"]?.messages ?? []).includes("later"));
  expect(shown(server().buffers["erin"]!.messages)).toEqual([]);
});

test("the DMs to save follow a nick change and a closed DM", async () => {
  const { fake, manager, server } = await connect();
  manager.openDm("net", "bob");
  manager.openDm("net", "erin");
  fake.sendRaw(":bob!b@fake.host NICK bobby");
  await until(() => Boolean(server().buffers["bobby"]));
  expect(manager.openDms()).toEqual({ net: ["bobby", "erin"] });
  manager.setActive("net", "erin");
  manager.handleInput("/part");
  expect(manager.openDms()).toEqual({ net: ["bobby"] });
  manager.setActive("net", "bobby");
  manager.handleInput("/part");
  expect(manager.openDms()).toEqual({});
});

test("a line from a server clock far ahead shows once after a restart, and the Log keeps it once (#143)", async () => {
  // No msgids, as ZNC: only the time can match the Replay to the Line.
  const { fake, texts, start } = await connect({ withhold: ["message-tags"] });
  fake.now = () => YEAR_2099;
  fake.say("alice", "#honk", "from 2099");
  await until(() => texts().includes("from 2099"));
  fake.now = () => Date.now();
  quitSynced();
  await start();
  const asked = () => fake.received.some((l) => l.command === "CHATHISTORY" && l.params[1] === "#honk");
  await until(asked, HISTORY_WAIT_MS);
  await fake.synced();
  const onScreen = shown(m!.getSnapshot().servers[0]!.buffers["#honk"]!.messages);
  expect(onScreen.filter((t) => t === "from 2099")).toHaveLength(1);
  expect(texts().filter((t) => t === "from 2099")).toHaveLength(1);
});

test("load older does not show a line from a server clock far ahead a second time (#143)", async () => {
  const { fake, manager, server, texts } = await connect();
  manager.handleInput("/clear");
  // The server clock runs a little ahead for one line, then far ahead for the next.
  fake.now = () => Date.now() + 10_000;
  fake.say("alice", "#honk", "a little ahead");
  fake.now = () => YEAR_2099;
  fake.say("alice", "#honk", "from 2099");
  fake.now = () => Date.now();
  await until(() => texts().includes("from 2099"));
  const messages = () => server().buffers["#honk"]!.messages;
  expect(shown(messages())).toEqual(["a little ahead", "from 2099"]);
  // The Log stored "from 2099" at the time it came, before "a little ahead".
  manager.loadOlder("net", "#honk");
  await Promise.resolve();
  expect(shown(messages()).filter((t) => t === "from 2099")).toHaveLength(1);
});

test("a live line from a server clock far ahead shows at the time it came, and moves no marker (#230)", async () => {
  const { fake, manager, server, rows } = await connect({ markReadDelayMs: 100 });
  fake.say("alice", "#honk", "on time");
  fake.now = () => YEAR_2099;
  const before = Date.now();
  fake.say("alice", "#honk", "from 2099");
  fake.say("alice", "#honk", "and after it");
  fake.now = () => Date.now();
  await until(() => rows().some((r) => r.text === "from 2099"));
  const line = server().buffers["#honk"]!.messages.find((x) => x.text === "from 2099")!;
  expect(line.timestamp).toBeGreaterThanOrEqual(before);
  expect(line.timestamp).toBeLessThan(YEAR_2099);
  expect(line.serverTime).toBe(YEAR_2099);
  // Reading #honk marks it read up to "on time", the newest line with a time it can trust, not in 2099 (#142).
  manager.setFocused(true);
  manager.setActive("net", "#honk");
  await until(() => fake.received.some((l) => l.command === "MARKREAD"));
  manager.setActive("net", "*status");
  await fake.synced();
  const marks = fake.received.filter((l) => l.command === "MARKREAD").map((l) => l.params[1]);
  const onTime = server().buffers["#honk"]!.messages.find((x) => x.text === "on time")!;
  expect(marks).toEqual([`timestamp=${new Date(onTime.timestamp).toISOString()}`]);
  expect(rows().filter((r) => r.text === "from 2099")).toHaveLength(1);
});

/** A time tag without its "Z": not the server-time format, so honk uses the time it came (#234). */
const NO_ZONE = "2026-11-28T10:00:00";

/** The Log's time of each message with `text`, and whether it is the server's. */
function logTimes(query: <T>(sql: string) => T[], text: string) {
  return query<{ ts: number; ts_server: number }>(`SELECT ts, ts_server FROM message WHERE text = '${text}'`);
}

test("a live line whose time tag has no Z shows and is logged at the time it came (#234)", async () => {
  const { fake, server, rows, query } = await connect();
  const before = Date.now();
  fake.sendRaw(`@time=${NO_ZONE} :alice!a@h PRIVMSG #honk :no zone`);
  await until(() => rows().some((r) => r.text === "no zone"));
  const line = server().buffers["#honk"]!.messages.find((x) => x.text === "no zone")!;
  expect(line.timestamp).toBeGreaterThanOrEqual(before);
  expect(line.timeFromServer).toBe(false);
  const [row] = logTimes(query, "no zone");
  expect(row!.ts).toBe(line.timestamp);
  expect(row!.ts_server).toBe(0);
});

test("a draft/multiline message whose BATCH time has no Z shows and is logged at the time it came (#234)", async () => {
  const { fake, server, rows, query } = await connect();
  const before = Date.now();
  fake.sendRaw(`@msgid=mz;time=${NO_ZONE} :alice!a@h BATCH +m draft/multiline #honk`);
  // Without a time, fakeircd would give each line its own, and the message would take the first's.
  fake.sendRaw(`@batch=m;time=${NO_ZONE} :alice!a@h PRIVMSG #honk :one`);
  fake.sendRaw(`@batch=m;time=${NO_ZONE} :alice!a@h PRIVMSG #honk :two`);
  fake.sendRaw(":fake.irc BATCH -m");
  await until(() => rows().some((r) => r.text === "one\ntwo"));
  const line = server().buffers["#honk"]!.messages.find((x) => x.text === "one\ntwo")!;
  expect(line.timestamp).toBeGreaterThanOrEqual(before);
  expect(line.timeFromServer).toBe(false);
  expect(logTimes(query, "one\ntwo")).toEqual([{ ts: line.timestamp, ts_server: 0 }]);
});

test("a History line whose time tag has no Z shows and is logged at the time it came (#234)", async () => {
  const { fake, server, rows, query } = await connect();
  const before = Date.now();
  fake.sendRaw(":fake.irc BATCH +h chathistory #honk");
  fake.sendRaw(`@batch=h;msgid=hz;time=${NO_ZONE} :bob!b@h PRIVMSG #honk :old no zone`);
  fake.sendRaw(":fake.irc BATCH -h");
  await until(() => rows().some((r) => r.text === "old no zone"));
  const line = server().buffers["#honk"]!.messages.find((x) => x.text === "old no zone")!;
  expect(line.timestamp).toBeGreaterThanOrEqual(before);
  expect(line.timeFromServer).toBe(false);
  expect(logTimes(query, "old no zone")).toEqual([{ ts: line.timestamp, ts_server: 0 }]);
});

test("60 DMs while honk was closed: the Log fills the gap past the first 50, each Line once", async () => {
  const { fake, texts, start } = await connect();
  quitSynced();
  for (let i = 1; i <= 60; i++) fake.say("dave", "goose", `dm ${i}`);
  await start();
  await until(() => texts().includes("dm 1"), HISTORY_WAIT_MS);

  const all = Array.from({ length: 60 }, (_, i) => `dm ${i + 1}`).toSorted();
  expect(texts().filter((t) => t.startsWith("dm ")).toSorted()).toEqual(all);
  const onScreen = shown(m!.getSnapshot().servers[0]!.buffers["dave"]!.messages);
  expect(onScreen.filter((t) => t.startsWith("dm ")).toSorted()).toEqual(all);
});

test("on the first start, with no Sync marker, honk does not ask who wrote to you", async () => {
  const { fake, server } = await connect();
  fake.say("alice", "#honk", "a live line after the MOTD");
  await until(() => shown(server().buffers["#honk"]!.messages).includes("a live line after the MOTD"));
  expect(fake.received.some((l) => l.command === "CHATHISTORY" && l.params[0] === "TARGETS")).toBe(false);
});

test("on the first start, with no Sync marker, a reopened DM still asks for its read marker and History", async () => {
  const { fake } = await connect({ openDms: ["erin"] });
  const sent = (command: string, params: string[]) =>
    fake.received.some((l) => l.command === command && l.params.join(" ") === params.join(" "));
  await until(() => sent("MARKREAD", ["erin"]) && sent("CHATHISTORY", ["LATEST", "erin", "*", "50"]), HISTORY_WAIT_MS);
});

test.each([
  ["leaves it out", (fake: FakeIrcd) => fake.hiddenTargets.add("dave")],
  ["fails", (fake: FakeIrcd) => (fake.failTargets = true)],
])("a DM open on screen gets the History it missed when TARGETS %s", async (_, setUp) => {
  const { fake, manager, server, texts } = await connect();
  fake.say("dave", "goose", "hi");
  await until(() => texts().includes("hi"));
  log!.setSyncMarker("net", Date.now());
  await whileAway(manager, () => {
    fake.say("dave", "goose", "while away");
    setUp(fake);
  });
  await until(() => texts().includes("while away"), HISTORY_WAIT_MS);

  expect(shown(server().buffers["dave"]!.messages)).toEqual(["hi", "while away"]);
});

/**
 * Puts the Sync marker back to `start` and reconnects, so the History after it plays
 * again. Waits until #honk has had `requests` History requests in all, and a moment more.
 */
async function replayHistory(fake: FakeIrcd, manager: IrcManager, start: number, requests: number) {
  log!.setSyncMarker("net", start);
  await whileAway(manager, () => {});
  const asked = () => fake.received.filter((l) => l.command === "CHATHISTORY" && l.params[1] === "#honk");
  await until(() => asked().length === requests, HISTORY_WAIT_MS);
  await fake.synced();
}

/** Disconnects, lets `away` happen on the server, and connects again. */
async function whileAway(manager: IrcManager, away: () => void | Promise<void>) {
  manager.disconnectServer("net");
  await away();
  await manager.connectServer("net");
}

test("a JOIN in a History batch enters the Log once, and still once after the batch plays again", async () => {
  const { fake, manager, rows } = await connect();
  const joins = () => rows().filter((r) => r.kind === "join" && r.nick === "dave");
  const start = Date.now();
  log!.setSyncMarker("net", start);
  await whileAway(manager, () => fake.join("dave", "#honk"));
  await until(() => joins().length > 0, HISTORY_WAIT_MS);
  expect(joins().map((r) => [r.buffer, r.ts_server, r.msgid !== null])).toEqual([["#honk", 1, true]]);

  // The same History again: the marker is back before the JOIN.
  await replayHistory(fake, manager, start, 3);
  expect(joins()).toHaveLength(1);
});

test("PART, KICK, QUIT and NICK Events and topics in History enter the Log as they do live", async () => {
  const { fake, manager, rows } = await connect();
  for (const nick of ["dave", "erin", "frank", "gina"]) fake.join(nick, "#honk");
  await until(() => rows().filter((r) => r.kind === "join").length === 5);
  log!.setSyncMarker("net", Date.now());
  await whileAway(manager, () => {
    fake.part("dave", "#honk", "bye");
    fake.kick("alice", "#honk", "erin", "spam");
    fake.quit("frank", "gone");
    fake.renick("gina", "gina_");
    fake.setTopic("#honk", "new topic", "alice");
  });
  const events = () =>
    rows()
      .filter((r) => r.kind !== "join" && r.kind !== "message")
      .map((r) => [r.buffer, r.kind, r.nick, r.subject, r.text]);
  await until(() => events().length === 5, HISTORY_WAIT_MS);
  expect(events()).toEqual([
    ["#honk", "part", "dave", null, "bye"],
    ["#honk", "kick", "alice", "erin", "spam"],
    ["#honk", "quit", "frank", null, "gone"],
    ["#honk", "nick", "gina", "gina_", ""],
    ["#honk", "topic", "alice", null, "new topic"],
  ]);
});

test("without draft/event-playback, Ergo's HistServ lines stay out of the Log", async () => {
  const { fake, manager, rows, texts } = await connect({ withhold: ["draft/event-playback"] });
  log!.setSyncMarker("net", Date.now());
  await whileAway(manager, () => {
    fake.join("dave", "#honk");
    fake.say("dave", "#honk", "hi");
  });
  await until(() => texts().includes("hi"), HISTORY_WAIT_MS);
  expect(rows().filter((r) => r.nick === "HistServ" || r.nick === "dave").map((r) => [r.kind, r.text])).toEqual([
    ["message", "hi"],
  ]);
});

test("each kind of Event seen live and then in History without msgids is one Line (#133)", async () => {
  // Without a msgid, the Replay check merges the two only when every field matches.
  const { fake, rows } = await connect({ withhold: ["message-tags"] });
  const lines = [
    `@time=${at(10)} :dave!d@h JOIN #honk`,
    `@time=${at(11)} :erin!e@h JOIN #honk`,
    `@time=${at(12)} :frank!f@h JOIN #honk`,
    `@time=${at(13)} :gina!g@h JOIN #honk`,
    `@time=${at(14)} :dave!d@h PART #honk :bye`,
    `@time=${at(15)} :alice!a@h KICK #honk erin :spam`,
    `@time=${at(16)} :frank!f@h QUIT :gone`,
    `@time=${at(17)} :gina!g@h NICK gina_`,
    `@time=${at(18)} :alice!a@h TOPIC #honk :new topic`,
  ];
  for (const line of lines) fake.sendRaw(line);
  const events = () =>
    rows()
      .filter((r) => r.nick !== "goose")
      .map((r) => [r.kind, r.nick, r.subject, r.text]);
  await until(() => events().length === lines.length);
  const live = events();

  fake.sendRaw(":fake.irc BATCH +r1 chathistory #honk");
  for (const line of lines) fake.sendRaw(`@batch=r1;${line.slice(1)}`);
  fake.sendRaw(`@batch=r1;time=${at(19)} :bob!b@h PRIVMSG #honk :new`);
  fake.sendRaw(":fake.irc BATCH -r1");
  await until(() => rows().some((r) => r.text === "new"));

  expect(events().filter((e) => e[0] !== "message")).toEqual(live);
  expect(live).toEqual([
    ["join", "dave", null, ""],
    ["join", "erin", null, ""],
    ["join", "frank", null, ""],
    ["join", "gina", null, ""],
    ["part", "dave", null, "bye"],
    ["kick", "alice", "erin", "spam"],
    ["quit", "frank", null, "gone"],
    ["nick", "gina", "gina_", ""],
    ["topic", "alice", null, "new topic"],
  ]);
});

test("an Event seen live and then again in History is one Line", async () => {
  const { fake, manager, rows } = await connect();
  const start = Date.now();
  fake.join("dave", "#honk");
  fake.part("dave", "#honk", "bye");
  const dave = () => rows().filter((r) => r.nick === "dave").map((r) => r.kind);
  await until(() => dave().length === 2);
  // The marker is back before them, so the reconnect's History holds them again.
  await replayHistory(fake, manager, start, 2);
  expect(dave()).toEqual(["join", "part"]);
});

describe("openLogLine: a search hit in its real Buffer (#119)", () => {
  const start = Date.parse("2026-11-01T10:00:00Z");
  /** A Log with `count` Lines "old 1" to "old <count>" in #honk, one second apart. */
  const seeded = (count: number) => (seeding: Log) => {
    for (let i = 1; i <= count; i++) {
      seeding.add("net", honk, { kind: "message", nick: "alice", text: `old ${i}`, time: start + i * 1000, timeFromServer: true });
    }
  };
  /** The hit for the Line with `text`, as a search result gives it. */
  const hitFor = (query: (sql: string) => unknown[], text: string) => {
    const [{ id }] = query(`SELECT id FROM message WHERE text = '${text}'`) as [{ id: number }];
    const view = log!.context(id)!;
    return { view, line: view.lines[view.match]! };
  };

  test("a hit already in the open Buffer switches to it and gives the Line", async () => {
    const { manager, server, query } = await connect({ noCaps: true, seed: seeded(50) });
    manager.setActive("net", STATUS_BUFFER);
    const { view, line } = hitFor(query, "old 20");
    const id = manager.openLogLine(view.serverId, view.buffer, line)?.lineId;
    expect(server().buffers["#honk"]!.messages.find((m) => m.id === id)?.text).toBe("old 20");
    expect(manager.getSnapshot().active).toEqual({ serverId: "net", buffer: "#honk" });
  });

  test("a hit older than the Buffer holds loads older pages until it is in the Buffer", async () => {
    const { manager, server, query } = await connect({ noCaps: true, seed: seeded(700) });
    expect(shown(server().buffers["#honk"]!.messages)[0]).toBe("old 501");
    const { view, line } = hitFor(query, "old 150");
    const id = manager.openLogLine(view.serverId, view.buffer, line)?.lineId;
    expect(id).toBeDefined();
    // The snapshot follows a moment later.
    await until(() => server().buffers["#honk"]!.messages.some((m) => m.id === id));
    expect(server().buffers["#honk"]!.messages.find((m) => m.id === id)?.text).toBe("old 150");
  });

  test("a hit with more than 5000 Lines after it is left to the Context view, and the Buffer stays as it was", async () => {
    const { manager, server, query } = await connect({ noCaps: true, seed: seeded(5200) });
    const before = server().buffers["#honk"]!.messages.length;
    const { view, line } = hitFor(query, "old 100");
    expect(manager.openLogLine(view.serverId, view.buffer, line)).toBeUndefined();
    expect(server().buffers["#honk"]!.messages).toHaveLength(before);
  });

  test("a hit that does not match a Line newer than the Buffer's oldest loads nothing", async () => {
    const { manager, server, query } = await connect({ noCaps: true, seed: seeded(300) });
    const before = server().buffers["#honk"]!.messages.length;
    const { view, line } = hitFor(query, "old 250");
    // Its row id matches no Line on screen.
    expect(manager.openLogLine(view.serverId, view.buffer, { ...line, id: 999_999 })).toBeUndefined();
    expect(server().buffers["#honk"]!.messages).toHaveLength(before);
  });

  test("a live Line on screen without a msgid matches its Log row that got one later", async () => {
    const { fake, manager, query, texts } = await connect();
    fake.sendRaw(`@time=${at(3)} :alice!a@h PRIVMSG #honk :no msgid here`);
    await until(() => texts().includes("no msgid here"));
    const { view, line } = hitFor(query, "no msgid here");
    expect(manager.openLogLine(view.serverId, view.buffer, { ...line, msgid: "late1" })).toBeDefined();
  });

  test("a hit in a Buffer that is not open is left to the Context view", async () => {
    const { manager, query } = await connect({
      noCaps: true,
      seed: (seeding) => seeding.add("net", { name: "#old", kind: "channel" }, {
        kind: "message", nick: "alice", text: "gone channel", time: start, timeFromServer: true,
      }),
    });
    const { view, line } = hitFor(query, "gone channel");
    expect(manager.openLogLine(view.serverId, view.buffer, line)).toBeUndefined();
    expect(manager.getSnapshot().active?.buffer).toBe("#honk");
  });
});

test("a kick of you is logged as a Mention, and reads as it does live after a restart", async () => {
  const { fake, rows, start, server } = await connect();
  fake.kick("op", "#honk", "bob", "spam");
  fake.kick("op", "#honk", "goose", "spam");
  await until(() => rows().filter((r) => r.kind === "kick").length === 2);
  expect(rows().filter((r) => r.kind === "kick").map((r) => [r.subject, r.mention])).toEqual([
    ["bob", 0],
    ["goose", 1],
  ]);
  quitSynced();
  await start();
  const shown = server().buffers["#honk"]!.messages.map((x) => x.text);
  expect(shown).toContain("op kicked you from #honk (spam)");
  expect(shown).toContain("bob was kicked by op (spam)");
});

describe("the backfill of a new Network (#243)", () => {
  /** The Lines of each Buffer in the Log, as "buffer: text", sorted. */
  const perBuffer = (rows: Row[]) =>
    rows.filter((r) => r.kind === "message").map((r) => `${r.buffer}: ${r.text}`).toSorted();
  /** "#honk: older line 1 of 130" ... for `count` lines of fillHistory. */
  const filled = (buffer: string, count: number) =>
    Array.from({ length: count }, (_, i) => `${buffer}: older line ${i + 1} of ${count}`);
  /** The CHATHISTORY requests of the backfill: TARGETS since 2000, and BEFORE. */
  const backfillRequests = (fake: FakeIrcd) =>
    fake.received.filter(
      (l) =>
        l.command === "CHATHISTORY" &&
        (l.params[0] === "BEFORE" || (l.params[0] === "TARGETS" && l.params[1] === timestampParam(BACKFILL_SINCE))),
    );
  /** History in #honk (joined), #old (not joined), and DMs from dave (open) and erin (not open). */
  const history = (fake: FakeIrcd) => {
    fake.fillHistory("#honk", 130);
    fake.fillHistory("#old", 30);
    fake.say("dave", "goose", "from dave");
    fake.say("erin", "goose", "from erin");
  };
  const everything = [
    ...filled("#honk", 130),
    ...filled("#old", 30),
    "dave: from dave",
    "erin: from erin",
  ].toSorted();

  test("the first start logs all the History of two channels and two DMs, each Line once, and shows none of it", async () => {
    const { fake, server, rows, checkIndex } = await connect({ backfill: true, openDms: ["dave"], serverSetup: history });
    await until(() => perBuffer(rows()).length >= everything.length, HISTORY_WAIT_MS);
    expect(perBuffer(rows())).toEqual(everything);
    // The screen has what the join and the open DM asked for, and no more: the latest 50
    // Lines of #honk, which hold your own JOIN too.
    const buffers = server().buffers;
    expect(Object.keys(buffers).toSorted()).toEqual(["#honk", STATUS_BUFFER, "dave"].toSorted());
    expect(shown(buffers["#honk"]!.messages)).toEqual(filled("#honk", 130).slice(81).map((t) => t.slice("#honk: ".length)));
    expect(fake.received.some((l) => l.command === "MARKREAD" && (l.params[0] === "erin" || l.params[0] === "#old"))).toBe(false);
    checkIndex();
  });

  test("a quit in the middle: the next start finishes it with no duplicates, and the one after asks nothing", async () => {
    const { fake, rows, start } = await connect({
      backfill: true,
      serverSetup: (fake) => {
        history(fake);
        // Nothing of #old comes back, so the backfill can't finish.
        fake.holdHistoryIn.add("#old");
      },
    });
    await until(() => fake.received.some((l) => l.command === "CHATHISTORY" && l.params[1] === "#old"), HISTORY_WAIT_MS);
    expect(log!.backfilled("net")).toBe(false);
    m!.disconnectAll();
    log!.close();
    fake.holdHistoryIn.clear();

    await start();
    await until(() => perBuffer(rows()).length >= everything.length, HISTORY_WAIT_MS);
    expect(perBuffer(rows())).toEqual(everything);
    await until(() => log!.backfilled("net"), HISTORY_WAIT_MS);
    m!.disconnectAll();
    log!.close();

    fake.received.length = 0;
    await start();
    fake.say("alice", "#honk", "a live line");
    await until(() => perBuffer(rows()).includes("#honk: a live line"));
    expect(backfillRequests(fake)).toEqual([]);
  });

  test("a server without labeled-response gets no backfill: its replies can't be told from the History of a join", async () => {
    const { fake, rows } = await connect({
      backfill: true,
      withhold: ["labeled-response"],
      serverSetup: (fake) => fake.fillHistory("#old", 30),
    });
    fake.say("alice", "#honk", "a live line");
    await until(() => perBuffer(rows()).includes("#honk: a live line"));
    expect(backfillRequests(fake)).toEqual([]);
    expect(perBuffer(rows()).filter((r) => r.startsWith("#old"))).toEqual([]);
  });

  test("a Network the Log knew before the backfill existed gets one backfill too", async () => {
    const { rows } = await connect({
      backfill: true,
      seed: (seeding) => {
        seeding.add("net", { name: "#honk", kind: "channel" }, { kind: "message", nick: "alice", text: "old run", time: Date.now() - 60_000, timeFromServer: true });
        seeding.setSyncMarker("net", Date.now() - 60_000);
      },
      serverSetup: (fake) => fake.fillHistory("#old", 30),
    });
    await until(() => perBuffer(rows()).filter((r) => r.startsWith("#old")).length === 30, HISTORY_WAIT_MS);
  });
});

describe("a read marker kept in the Log, for a server without draft/read-marker (#706)", () => {
  /** Plain Libera: no read markers and no History, so only the Log remembers. */
  const plainServer = ["draft/read-marker", "draft/chathistory"];
  const firstUnreadText = (buffer: { messages: { id: string; text: string }[]; firstUnreadId?: string }) =>
    buffer.messages.find((x) => x.id === buffer.firstUnreadId)?.text;

  test("after a restart, the lines after the last one you read are unread, with their mention", async () => {
    const { fake, manager, server, start } = await connect({ withhold: plainServer, markReadDelayMs: 10 });
    manager.setFocused(true);
    manager.noteInput();
    fake.say("alice", "#honk", "read on screen");
    await until(() => server().buffers["#honk"]!.messages.some((x) => x.text === "read on screen"));
    // Longer than markReadDelayMs: honk marks #honk read when you leave it.
    await Bun.sleep(50);
    manager.setActive("net", STATUS_BUFFER);
    fake.say("bob", "#honk", "chat you missed");
    fake.say("alice", "#honk", "goose: did the fix land?");
    await until(() => server().buffers["#honk"]!.unread === 2);
    quitSynced();

    await start();
    const honk = server().buffers["#honk"]!;
    expect(honk.messages.map((x) => x.text)).toContain("read on screen");
    expect(honk.unread).toBe(2);
    expect(honk.hasMention).toBe(true);
    expect(firstUnreadText(honk)).toBe("chat you missed");
  });

  test("a DM open in the last run keeps its unread lines after a restart", async () => {
    const { fake, manager, server, start } = await connect({ withhold: plainServer, markReadDelayMs: 10 });
    manager.setFocused(true);
    manager.noteInput();
    fake.say("alice", "goose", "read on screen");
    await until(() => server().buffers["alice"] !== undefined);
    manager.setActive("net", "alice");
    await Bun.sleep(50);
    manager.setActive("net", "#honk");
    fake.say("alice", "goose", "are you around?");
    await until(() => server().buffers["alice"]!.unread === 1);
    quitSynced();

    await start(["alice"]);
    const alice = server().buffers["alice"]!;
    expect(alice.messages.map((x) => x.text)).toContain("read on screen");
    expect(alice.unread).toBe(1);
    expect(alice.hasMention).toBe(true);
    expect(firstUnreadText(alice)).toBe("are you around?");
  });

  test("a channel renamed to a name the Log already has keeps how far you read it", async () => {
    const { fake, manager, server } = await connect({
      withhold: plainServer,
      markReadDelayMs: 10,
      // Lines of an older #goose, never read: its row has no marker.
      seed: (seeding) =>
        seeding.add("net", { name: "#goose", kind: "channel" }, {
          kind: "message", nick: "carol", text: "from yesterday", time: Date.now() - 86_400_000, timeFromServer: true,
        }),
    });
    manager.setFocused(true);
    manager.noteInput();
    fake.say("alice", "#honk", "read on screen");
    await until(() => server().buffers["#honk"]!.messages.some((x) => x.text === "read on screen"));
    await Bun.sleep(50);
    manager.setActive("net", STATUS_BUFFER);
    fake.renameChannel("#honk", "#goose");
    await until(() => server().buffers["#goose"] !== undefined);
    fake.say("bob", "#goose", "chat you missed");
    await until(() => server().buffers["#goose"]!.unread === 1);

    // A new Buffer reads its marker from the Log, as after a restart. Without focus,
    // the joined #goose on screen is not marked read at once.
    manager.setFocused(false);
    manager.handleInput("/part #goose");
    await until(() => server().buffers["#goose"] === undefined);
    manager.handleInput("/join #goose");
    await until(() => server().buffers["#goose"]?.messages.some((x) => x.text === "You joined #goose") === true);
    const goose = server().buffers["#goose"]!;
    expect(goose.messages.map((x) => x.text)).toContain("read on screen");
    expect(goose.unread).toBe(1);
    expect(firstUnreadText(goose)).toBe("chat you missed");
  });
});

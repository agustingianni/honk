import { afterEach, describe, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { server as testServer } from "../testFixtures.ts";
import {
  askOlder,
  History,
  HISTORY_REPLY_MS,
  type HistoryEdge,
  type HistoryHost,
  type HistoryRequest,
  takeFailedHistoryRequest,
  takeHistoryRequest,
} from "./history.ts";
import { findBuffer, makeMessage } from "./buffers.ts";
import { casemappingOf, chantypesOf } from "./names.ts";
import { nameKey } from "./protocol/casemapping.ts";
import type { LatestReply } from "./offlineTimes.ts";
import { Isupport } from "./protocol/isupport.ts";
import { parseMessage } from "./protocol/message.ts";
import type { Batch, Line, Session } from "./protocol/index.ts";
import type { ChatMessage } from "../types.ts";

/** A Session that records each line it sends as "COMMAND params... [label]". */
function fakeSession(caps: string[] = ["labeled-response"]): { session: Session; sent: string[] } {
  const sent: string[] = [];
  const session = {
    caps: new Set(caps),
    chathistoryLimit: undefined,
    isupport: new Isupport(),
    send: (command: string, params: string[], opts?: { tags?: { label?: string } }) =>
      void sent.push([command, ...params, opts?.tags?.label ?? ""].join(" ").trim()),
  } as unknown as Session;
  return { session, sent };
}

/** A closed chathistory batch for `target` that holds `lines` (raw IRC lines). A time tag gives a line its time. */
function historyBatch(target: string, lines: string[], label?: string): Batch {
  const items: Line[] = lines.map((raw) => {
    const msg = parseMessage(raw)!;
    const tagged = msg.tags.get("time");
    return {
      kind: "line",
      msg,
      batch: undefined,
      time: tagged === undefined ? 0 : Date.parse(tagged),
      timeFromServer: tagged !== undefined,
      encoding: "utf-8",
    };
  });
  return {
    ref: "b",
    type: "chathistory",
    params: [target],
    tags: new Map(label === undefined ? [] : [["label", label]]),
    time: undefined,
    parent: undefined,
    items,
    closed: true,
    incomplete: false,
  };
}

/** A History whose host records each Line it shows as "buffer: from text". */
function setup(pending: HistoryRequest[] = []) {
  const server = testServer("lab");
  const shown: string[] = [];
  const lines: ChatMessage[] = [];
  const replies: ({ target: string } & LatestReply)[] = [];
  const edges = new Map<string, HistoryEdge>();
  const host: HistoryHost = {
    nick: () => server.nick,
    fold: (name) => nameKey(name, casemappingOf(server)),
    chantypes: () => chantypesOf(server),
    show: (buffer, m) => {
      lines.push(m);
      shown.push(`${buffer}: ${m.from ?? "-"} ${m.text}`);
      return true;
    },
    redact: () => {},
    log: () => undefined,
    latestCame: (target, reply) => replies.push({ target, ...reply }),
    ignored: () => false,
    relay: (_source, _target, m) => m,
    hasBridges: () => false,
  };
  return { shown, lines, replies, edges, history: new History(host, pending, edges) };
}

describe("History requests", () => {
  test("a labeled batch takes its own request; an unlabeled one takes the one for its target", () => {
    const pending: HistoryRequest[] = [{ target: "#a", label: "h1" }, { target: "#b" }];
    expect(takeHistoryRequest(pending, undefined, "#a")).toBeUndefined();
    expect(takeHistoryRequest(pending, "h1", "#zzz")?.target).toBe("#a");
    expect(takeHistoryRequest(pending, undefined, "#b")?.target).toBe("#b");
    expect(pending).toEqual([]);
  });

  test("an unlabeled batch with a Line newer than where a /history asked from skips that /history (#194)", () => {
    const pending: HistoryRequest[] = [
      { target: "#b", history: { asked: 50, before: 1_000 } },
      { target: "#b", fill: { after: 500, until: 5_000, pages: 1 } },
    ];
    expect(takeHistoryRequest(pending, undefined, "#b", 2_000)?.fill).toBeDefined();
    expect(takeHistoryRequest(pending, undefined, "#b", 900)?.history).toBeDefined();
  });

  test("an unlabeled request that got no reply in time is dropped; a labeled one still waits (#194)", () => {
    const old = Date.now() - HISTORY_REPLY_MS - 1;
    const pending: HistoryRequest[] = [{ target: "#a", askedAt: old }, { target: "#a", label: "h1", askedAt: old }];
    expect(takeHistoryRequest(pending, undefined, "#a")).toBeUndefined();
    expect(pending).toEqual([{ target: "#a", label: "h1", askedAt: old }]);
  });

  test("an unlabeled FAIL that names no target ends every unlabeled request", () => {
    const pending: HistoryRequest[] = [{ target: "#a" }, { target: "#b", label: "h2" }, { target: "#c" }];
    expect(takeFailedHistoryRequest(pending, undefined, undefined)).toBeUndefined();
    expect(pending).toEqual([{ target: "#b", label: "h2" }]);
  });

  test("/history asks from just after the oldest chat Line, with the Lines of its time on top", () => {
    const { session, sent } = fakeSession();
    const at = (s: number) => Date.UTC(2026, 10, 28, 21, 35, s);
    const messages = [
      makeMessage("system", "Topic: Rust talk", { timestamp: at(0) }),
      makeMessage("message", "one", { from: "alice", timestamp: at(7) }),
      makeMessage("message", "two", { from: "bob", timestamp: at(7) }),
      makeMessage("message", "three", { from: "alice", timestamp: at(9) }),
    ];
    const pending: HistoryRequest[] = [];
    askOlder(session, pending, "#rust", "#rust", messages, 50);
    expect(sent).toEqual([`CHATHISTORY BEFORE #rust timestamp=2026-11-28T21:35:07.001Z 52 ${pending[0]?.label}`]);
    expect(pending[0]?.history).toEqual({ asked: 52, beforeLineId: messages[1]!.id, before: at(7) });
  });

  test("/history in an empty Buffer asks for the latest Lines, without a label when there is no labeled-response", () => {
    const { session, sent } = fakeSession([]);
    const pending: HistoryRequest[] = [];
    askOlder(session, pending, "#rust", "#rust", [], 50);
    expect(sent).toEqual(["CHATHISTORY LATEST #rust * 50"]);
    expect(pending).toEqual([
      { target: "#rust", label: undefined, askedAt: expect.any(Number), history: { asked: 50, beforeLineId: undefined } },
    ]);
  });

  test("/history anchors on the oldest line of the last batch, an Event too, when it is older than the screen (#150)", () => {
    const { session, sent } = fakeSession();
    const at = (s: number) => Date.UTC(2026, 10, 28, 21, 35, s);
    const messages = [makeMessage("message", "hi", { from: "alice", timestamp: at(9) })];
    const pending: HistoryRequest[] = [];
    // The last batch was Events only, the oldest two of them at 21:35:02.
    askOlder(session, pending, "#rust", "#rust", messages, 50, { time: at(2), count: 2 });
    expect(sent).toEqual([`CHATHISTORY BEFORE #rust timestamp=2026-11-28T21:35:02.001Z 52 ${pending[0]?.label}`]);
    // Its Lines still go before the oldest Line on screen.
    expect(pending[0]?.history).toEqual({ asked: 52, beforeLineId: messages[0]!.id, before: at(2) });
  });

  test("/history asks for the larger count on top when the edge and the screen have the same time", () => {
    const { session, sent } = fakeSession([]);
    const at = Date.UTC(2026, 10, 28, 21, 35, 2);
    const messages = [makeMessage("message", "hi", { from: "alice", timestamp: at })];
    askOlder(session, [], "#rust", "#rust", messages, 50, { time: at, count: 3 });
    expect(sent).toEqual(["CHATHISTORY BEFORE #rust timestamp=2026-11-28T21:35:02.001Z 53"]);
  });

  test("/history in a Buffer with no chat Line anchors on the last batch, not LATEST again (#150)", () => {
    const { session, sent } = fakeSession([]);
    const pending: HistoryRequest[] = [];
    askOlder(session, pending, "#rust", "#rust", [], 50, { time: Date.UTC(2026, 10, 28, 21, 35, 2), count: 1 });
    expect(sent).toEqual(["CHATHISTORY BEFORE #rust timestamp=2026-11-28T21:35:02.001Z 51"]);
  });
});

describe("History.batchEnd", () => {
  test("a batch shows its chat Lines; of CTCP only /me shows, as live", () => {
    const { shown, history } = setup();
    const batch = historyBatch("#rust", [
      ":alice!a@h PRIVMSG #rust :hi",
      ":alice!a@h PRIVMSG #rust :\x01ACTION waves\x01",
      ":alice!a@h PRIVMSG #rust :\x01VERSION\x01",
      ":alice!a@h NOTICE #rust :\x01VERSION honk\x01",
      ":alice!a@h NOTICE #rust :heads up",
      ":bob!b@h JOIN #rust",
    ]);
    history.batchEnd(fakeSession().session, batch);
    expect(shown).toEqual(["#rust: alice hi", "#rust: alice waves", "#rust: alice heads up"]);
  });

  test("a line to the ops of the channel (@#rust) shows marked, as it does live", () => {
    const { shown, history } = setup();
    const batch = historyBatch("#rust", [
      ":alice!a@h PRIVMSG @#rust :ops only",
      ":ChanServ!s@services NOTICE +#rust :voiced only",
      ":alice!a@h PRIVMSG #rust :everyone",
    ]);
    history.batchEnd(fakeSession().session, batch);
    expect(shown).toEqual(["#rust: alice [@] ops only", "#rust: ChanServ [+] voiced only", "#rust: alice everyone"]);
  });

  test("an Ergo HistServ line shows as an Event with its text as it came, not as chat", () => {
    const { lines, history } = setup();
    const batch = historyBatch("#rust", [
      "@msgid=_AB12;time=2026-11-28T21:35:07.000Z :HistServ!HistServ@ergo.test PRIVMSG #rust :dave joined the channel",
      ":alice!a@h PRIVMSG #rust :hi",
    ]);
    history.batchEnd(fakeSession().session, batch);
    expect(lines.map((m) => [m.kind, m.from, m.text, m.msgid, m.isHistory])).toEqual([
      ["join", undefined, "dave joined the channel", "_AB12", true],
      ["message", "alice", "hi", undefined, true],
    ]);
  });

  test("the latest History reports its new chat Lines; a HistServ Event is not one of them", () => {
    const { history, replies } = setup();
    const batch = historyBatch("#rust", [
      "@msgid=_AB12;time=2026-11-28T21:35:07.000Z :HistServ!HistServ@ergo.test PRIVMSG #rust :dave joined the channel",
      "@msgid=_AB13;time=2026-11-28T21:35:09.000Z :dave!d@h PRIVMSG #rust :hi",
    ]);
    history.batchEnd(fakeSession().session, batch);
    // Only "hi" counts. (This helper's Lines carry no time, so the times are not checked.)
    expect(replies.map((r) => [r.target, r.newTimes.length, r.full, r.incomplete])).toEqual([["#rust", 1, false, false]]);
  });

  test("a NOTICE from HistServ, such as its reply to /msg HistServ help, stays a notice", () => {
    const { lines, history } = setup();
    history.batchEnd(fakeSession().session, historyBatch("HistServ", [":HistServ!HistServ@ergo.test NOTICE goose :HistServ HELP"]));
    expect(lines.map((m) => [m.kind, m.from, m.text])).toEqual([["notice", "HistServ", "HistServ HELP"]]);
  });

  test("a /history that brings nothing new says the server has no older messages", () => {
    const pending: HistoryRequest[] = [{ target: "#rust", label: "h1", history: { asked: 50 } }];
    const { shown, history } = setup(pending);
    history.batchEnd(fakeSession().session, historyBatch("#rust", [], "h1"));
    expect(shown).toEqual(["#rust: - The server has no older messages in #rust."]);
    expect(pending).toEqual([]);
  });

  test("a batch of Events only tells the host where its oldest line is (#150)", () => {
    const { shown, edges, history } = setup();
    const batch = historyBatch("#Rust", [
      "@time=2026-11-28T21:35:02.000Z :dave!d@h JOIN #Rust",
      "@time=2026-11-28T21:35:02.000Z :dave!d@h PART #Rust",
      "@time=2026-11-28T21:35:03.000Z :erin!e@h JOIN #Rust",
    ]);
    history.batchEnd(fakeSession().session, batch);
    expect(shown).toEqual([]);
    expect([...edges]).toEqual([["#rust", { time: Date.UTC(2026, 10, 28, 21, 35, 2), count: 2 }]]);
  });

  test("a /history that brings only older Events does not say there are no older messages (#150)", () => {
    const before = Date.UTC(2026, 10, 28, 21, 35, 2);
    const pending: HistoryRequest[] = [{ target: "#rust", label: "h1", history: { asked: 51, before } }];
    const { shown, edges, history } = setup(pending);
    const batch = historyBatch("#rust", [
      "@time=2026-11-28T21:35:01.000Z :dave!d@h JOIN #rust",
      "@time=2026-11-28T21:35:02.000Z :dave!d@h PART #rust",
    ], "h1");
    history.batchEnd(fakeSession().session, batch);
    expect(shown).toEqual([]);
    expect([...edges]).toEqual([["#rust", { time: Date.UTC(2026, 10, 28, 21, 35, 1), count: 1 }]]);
  });

  test("the latest History after a reconnect does not move the edge forward (#150)", () => {
    const { edges, history } = setup();
    edges.set("#rust", { time: Date.UTC(2026, 10, 28, 21, 0, 0), count: 1 });
    history.batchEnd(fakeSession().session, historyBatch("#rust", ["@time=2026-11-28T21:35:02.000Z :dave!d@h JOIN #rust"]));
    expect([...edges]).toEqual([["#rust", { time: Date.UTC(2026, 10, 28, 21, 0, 0), count: 1 }]]);
  });

  test("a /history batch whose lines have no server time does not count them as older", () => {
    const pending: HistoryRequest[] = [{ target: "#rust", label: "h1", history: { asked: 51, before: 5_000 } }];
    const { shown, history } = setup(pending);
    history.batchEnd(fakeSession().session, historyBatch("#rust", [":dave!d@h PART #rust"], "h1"));
    expect(shown).toEqual(["#rust: - The server has no older messages in #rust."]);
  });

  test("a /history that brings only the lines of the time it asked from says there are no older messages", () => {
    const before = Date.UTC(2026, 10, 28, 21, 35, 2);
    const pending: HistoryRequest[] = [{ target: "#rust", label: "h1", history: { asked: 51, before } }];
    const { shown, history } = setup(pending);
    const batch = historyBatch("#rust", ["@time=2026-11-28T21:35:02.000Z :dave!d@h PART #rust"], "h1");
    history.batchEnd(fakeSession().session, batch);
    expect(shown).toEqual(["#rust: - The server has no older messages in #rust."]);
  });

  test("an inner History batch waits for the outer one", () => {
    const { shown, history } = setup();
    const inner = historyBatch("#rust", [":alice!a@h PRIVMSG #rust :hi"]);
    const outer = { ...historyBatch("", []), type: "znc.in/playback" };
    history.batchEnd(fakeSession().session, { ...inner, parent: outer });
    expect(shown).toEqual([]);
  });
});

describe("/history in a busy channel (#150)", () => {
  let irc: FakeIrcd | undefined;
  let m: IrcManager | undefined;
  afterEach(async () => {
    m?.disconnectAll();
    await irc?.stop();
  });

  test("Events that fill the latest History do not hide the older messages", async () => {
    irc = await FakeIrcd.start({ network: "alpha" });
    irc.fillHistory("#honk", 5);
    for (let i = 0; i < 30; i++) {
      irc.join("dave", "#honk");
      irc.part("dave", "#honk");
    }
    m = new IrcManager({});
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
    const texts = () =>
      findBuffer(m!.getSnapshot().servers.find((s) => s.id === "alpha"), "#honk")?.messages.map((x) => x.text) ?? [];
    const latest = () => irc!.received.filter((l) => l.command === "CHATHISTORY").length;
    await until(() => latest() >= 1);
    // A line sent after the latest History comes after it, so that batch is handled.
    irc.say("erin", "#honk", "now");
    await until(() => texts().includes("now"));
    m.setActive("alpha", "#honk");
    m.handleInput("/history");
    await until(() => texts().includes("older line 5 of 5"));
    expect(texts().filter((t) => t.startsWith("older line"))).toEqual([1, 2, 3, 4, 5].map((n) => `older line ${n} of 5`));
    expect(texts().some((t) => t.includes("no older messages"))).toBe(false);
    const asked = () => irc!.received.filter((l) => l.command === "CHATHISTORY").map((l) => l.params[0]);
    expect(asked()).toEqual(["LATEST", "BEFORE"]);
    // After /clear, /history starts over from the latest Lines.
    m.handleInput("/clear");
    m.handleInput("/history");
    await until(() => asked().length === 3);
    expect(asked()[2]).toBe("LATEST");
  });

  test("a channel closed and joined again: /history asks from its new latest History, not from where the old one reached", async () => {
    irc = await FakeIrcd.start({ network: "alpha" });
    irc.fillHistory("#honk", 5);
    for (let i = 0; i < 30; i++) {
      irc.join("dave", "#honk");
      irc.part("dave", "#honk");
    }
    m = new IrcManager({});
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
    const buffer = () => findBuffer(m!.getSnapshot().servers.find((s) => s.id === "alpha"), "#honk");
    const texts = () => buffer()?.messages.map((x) => x.text) ?? [];
    const history = () => irc!.received.filter((l) => l.command === "CHATHISTORY");
    await until(() => history().length >= 1);
    irc.say("erin", "#honk", "now");
    await until(() => texts().includes("now"));
    m.setActive("alpha", "#honk");
    // The first /history reaches back to the older lines, past the Events.
    m.handleInput("/history");
    await until(() => texts().includes("older line 5 of 5"));
    m.handleInput("/close");
    await until(() => !buffer());
    m.handleInput("/join #honk");
    await until(() => history().length === 3);
    irc.say("erin", "#honk", "again");
    await until(() => texts().includes("again"));
    m.setActive("alpha", "#honk");
    m.handleInput("/history");
    await until(() => history().length === 4);
    // It asks from the oldest Event of the latest History, as the first /history did. Your
    // PART and JOIN are 2 more Events, so that can be a little later, never earlier: the
    // older lines the first /history reached are minutes older.
    expect(history().map((l) => l.params[0])).toEqual(["LATEST", "BEFORE", "LATEST", "BEFORE"]);
    const askedFrom = (i: number) => Date.parse(history()[i]!.params[2]!.replace("timestamp=", ""));
    expect(askedFrom(3)).toBeGreaterThanOrEqual(askedFrom(1));
  });
});

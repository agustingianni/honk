import { describe, expect, test } from "bun:test";
import { askOlder, History, type HistoryHost, type HistoryRequest, takeFailedHistoryRequest, takeHistoryRequest } from "./history.ts";
import { makeMessage } from "./buffers.ts";
import type { LatestReply } from "./offlineTimes.ts";
import { Isupport } from "./protocol/isupport.ts";
import { parseMessage } from "./protocol/message.ts";
import type { Batch, Line, Session } from "./protocol/index.ts";
import type { ChatMessage, ServerState } from "../types.ts";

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

/** A closed chathistory batch for `target` that holds `lines` (raw IRC lines). */
function historyBatch(target: string, lines: string[], label?: string): Batch {
  const items: Line[] = lines.map((raw) => ({
    kind: "line",
    msg: parseMessage(raw)!,
    batch: undefined,
    time: 0,
    timeFromServer: false,
    encoding: "utf-8",
  }));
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
  const server = { id: "lab", nick: "goose", casemapping: "rfc1459", buffers: {}, bufferOrder: [] } as unknown as ServerState;
  const shown: string[] = [];
  const lines: ChatMessage[] = [];
  const replies: ({ target: string } & LatestReply)[] = [];
  const host: HistoryHost = {
    server: () => server,
    show: (_id, buffer, m) => {
      lines.push(m);
      shown.push(`${buffer}: ${m.from ?? "-"} ${m.text}`);
      return true;
    },
    redact: () => {},
    log: () => undefined,
    latestCame: (_id, target, reply) => replies.push({ target, ...reply }),
    pending: () => pending,
  };
  return { shown, lines, replies, history: new History(host) };
}

describe("History requests", () => {
  test("a labeled batch takes its own request; an unlabeled one takes the one for its target", () => {
    const pending: HistoryRequest[] = [{ target: "#a", label: "h1" }, { target: "#b" }];
    expect(takeHistoryRequest(pending, undefined, "#a")).toBeUndefined();
    expect(takeHistoryRequest(pending, "h1", "#zzz")?.target).toBe("#a");
    expect(takeHistoryRequest(pending, undefined, "#b")?.target).toBe("#b");
    expect(pending).toEqual([]);
  });

  test("an unlabeled FAIL that names no target ends every unlabeled request", () => {
    const pending: HistoryRequest[] = [{ target: "#a" }, { target: "#b", label: "h2" }, { target: "#c" }];
    expect(takeFailedHistoryRequest(pending, undefined, undefined)).toBeUndefined();
    expect(pending).toEqual([{ target: "#b", label: "h2" }]);
  });

  test("/history asks from just after the oldest chat Line, with the Lines of its time on top", () => {
    const { session, sent } = fakeSession();
    const at = (s: number) => new Date(Date.UTC(2026, 10, 28, 21, 35, s));
    const messages = [
      makeMessage("system", "Topic: Rust talk", { timestamp: at(0) }),
      makeMessage("message", "one", { from: "alice", timestamp: at(7) }),
      makeMessage("message", "two", { from: "bob", timestamp: at(7) }),
      makeMessage("message", "three", { from: "alice", timestamp: at(9) }),
    ];
    const pending: HistoryRequest[] = [];
    askOlder(session, pending, "#rust", "#rust", messages, 50);
    expect(sent).toEqual([`CHATHISTORY BEFORE #rust timestamp=2026-11-28T21:35:07.001Z 52 ${pending[0]?.label}`]);
    expect(pending[0]?.history).toEqual({ asked: 52, beforeLineId: messages[1]!.id });
  });

  test("/history in an empty Buffer asks for the latest Lines, without a label when there is no labeled-response", () => {
    const { session, sent } = fakeSession([]);
    const pending: HistoryRequest[] = [];
    askOlder(session, pending, "#rust", "#rust", [], 50);
    expect(sent).toEqual(["CHATHISTORY LATEST #rust * 50"]);
    expect(pending).toEqual([{ target: "#rust", label: undefined, history: { asked: 50, beforeLineId: undefined } }]);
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
    history.batchEnd("lab", fakeSession().session, batch);
    expect(shown).toEqual(["#rust: alice hi", "#rust: alice waves", "#rust: alice heads up"]);
  });

  test("a line to the ops of the channel (@#rust) shows marked, as it does live", () => {
    const { shown, history } = setup();
    const batch = historyBatch("#rust", [
      ":alice!a@h PRIVMSG @#rust :ops only",
      ":ChanServ!s@services NOTICE +#rust :voiced only",
      ":alice!a@h PRIVMSG #rust :everyone",
    ]);
    history.batchEnd("lab", fakeSession().session, batch);
    expect(shown).toEqual(["#rust: alice [@] ops only", "#rust: ChanServ [+] voiced only", "#rust: alice everyone"]);
  });

  test("an Ergo HistServ line shows as an Event with its text as it came, not as chat", () => {
    const { lines, history } = setup();
    const batch = historyBatch("#rust", [
      "@msgid=_AB12;time=2026-11-28T21:35:07.000Z :HistServ!HistServ@ergo.test PRIVMSG #rust :dave joined the channel",
      ":alice!a@h PRIVMSG #rust :hi",
    ]);
    history.batchEnd("lab", fakeSession().session, batch);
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
    history.batchEnd("lab", fakeSession().session, batch);
    // Only "hi" counts. (This helper's Lines carry no time, so the times are not checked.)
    expect(replies.map((r) => [r.target, r.newTimes.length, r.full, r.incomplete])).toEqual([["#rust", 1, false, false]]);
  });

  test("a NOTICE from HistServ, such as its reply to /msg HistServ help, stays a notice", () => {
    const { lines, history } = setup();
    history.batchEnd("lab", fakeSession().session, historyBatch("HistServ", [":HistServ!HistServ@ergo.test NOTICE goose :HistServ HELP"]));
    expect(lines.map((m) => [m.kind, m.from, m.text])).toEqual([["notice", "HistServ", "HistServ HELP"]]);
  });

  test("a /history that brings nothing new says the server has no older messages", () => {
    const pending: HistoryRequest[] = [{ target: "#rust", label: "h1", history: { asked: 50 } }];
    const { shown, history } = setup(pending);
    history.batchEnd("lab", fakeSession().session, historyBatch("#rust", [], "h1"));
    expect(shown).toEqual(["#rust: - The server has no older messages in #rust."]);
    expect(pending).toEqual([]);
  });

  test("an inner History batch waits for the outer one", () => {
    const { shown, history } = setup();
    const inner = historyBatch("#rust", [":alice!a@h PRIVMSG #rust :hi"]);
    const outer = { ...historyBatch("", []), type: "znc.in/playback" };
    history.batchEnd("lab", fakeSession().session, { ...inner, parent: outer });
    expect(shown).toEqual([]);
  });
});

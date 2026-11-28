import { describe, expect, test } from "bun:test";
import { fakeClock } from "../../fakeClock.ts";
import { clampLimit, fetchHistory, historyBatch, historyMessages } from "./history.ts";
import { parseMessage } from "./message.ts";
import { Requests, type RequestOptions } from "./requests.ts";
import { Stream, type Batch } from "./stream.ts";
import { view } from "./view.ts";

function setup(labels = true, limit?: number) {
  const clock = fakeClock();
  const sent: string[] = [];
  const stream = new Stream(clock.now, (e) => {
    throw e;
  });
  // The line is sent at once: the timeout starts.
  const req: Requests = new Requests(
    (l) => {
      sent.push(l);
      req.sent(l);
    },
    clock,
    () => labels,
  );
  stream.listen(req.onIncoming);
  const closed: Batch[] = [];
  stream.listen((i) => {
    if (i.kind === "batch" && !i.batch.parent) closed.push(i.batch);
  });
  const feed = (...lines: string[]) => {
    for (const l of lines) {
      const m = parseMessage(l);
      if (m) stream.receive(m);
    }
  };
  const client = {
    request: (command: string, params: readonly string[], o?: RequestOptions) => req.request(command, params, o),
    chathistoryLimit: limit,
  };
  return { sent, feed, client, closed };
}

describe("history", () => {
  test("clamped to ISUPPORT CHATHISTORY (#147)", () => {
    expect([clampLimit(2000, 1000), clampLimit(50, 1000), clampLimit(50, undefined), clampLimit(50, 0)]).toEqual([
      1000, 50, 50, 50,
    ]);
  });

  test("History lines get the same typed view as live lines, CTCP included", async () => {
    const { feed, client, sent } = setup(true, 1000);
    const p = fetchHistory(client, "LATEST", "#c", "*", 5000);
    expect(sent).toEqual(["@label=h1 CHATHISTORY LATEST #c * 1000"]);
    const action = ":alice!a@h PRIVMSG #c :\x01ACTION waves\x01";
    feed(
      "@label=h1 BATCH +h chathistory #c",
      `@batch=h;msgid=1;time=2026-11-28T10:00:00.000Z ${action}`,
      "@batch=h;msgid=2;time=2026-11-28T10:00:01.000Z :bob!b@h JOIN #c",
      "@batch=h;msgid=3;time=2026-11-28T10:00:02.000Z :bob!b@h NOTICE #c :hi",
      "BATCH -h",
    );
    const { messages, limit } = await p;
    expect(limit).toBe(1000);
    const live = parseMessage(action);
    expect(messages[0]?.view).toEqual(live ? view(live) : undefined);
    expect(messages.map((m) => m.view)).toEqual([
      {
        type: "privmsg",
        from: "alice",
        target: "#c",
        text: "\x01ACTION waves\x01",
        ctcp: { command: "ACTION", text: "waves" },
      },
      { type: "join", nick: "bob", channel: "#c" },
      { type: "notice", from: "bob", target: "#c", text: "hi" },
    ]);
    expect(messages.map((m) => [m.msgid, m.time])).toEqual([
      ["1", Date.UTC(2026, 10, 28, 10, 0, 0)],
      ["2", Date.UTC(2026, 10, 28, 10, 0, 1)],
      ["3", Date.UTC(2026, 10, 28, 10, 0, 2)],
    ]);
  });

  test("multiline nested in History (ergo) is one message; soju's labeled-response wrapper is opened", async () => {
    const { feed, client } = setup(true);
    const p = client.request("CHATHISTORY", ["LATEST", "#c", "*", "10"]);
    feed(
      "@label=h1 BATCH +L labeled-response",
      "@batch=L BATCH +h chathistory #c",
      "@batch=h;msgid=1 :a!a@h PRIVMSG #c :one",
      "@batch=h;msgid=ml BATCH +m draft/multiline #c",
      "@batch=m :a!a@h PRIVMSG #c :part A",
      "@batch=m;draft/multiline-concat :a!a@h PRIVMSG #c : and more",
      "@batch=m :a!a@h PRIVMSG #c :part B",
      "BATCH -m",
      "BATCH -h",
      "BATCH -L",
    );
    const b = historyBatch(await p);
    if (!b) throw new Error("no chathistory batch");
    const msgs = historyMessages(b);
    expect(msgs.map((m) => [m.msgid, m.view?.type === "privmsg" ? m.view.text : undefined, m.lines.length])).toEqual([
      ["1", "one", 1],
      ["ml", "part A and more\npart B", 3],
    ]);
  });

  test("a multiline message takes its time and msgid from its BATCH line (ergo), not the arrival time", () => {
    const { feed, closed } = setup();
    feed(
      "BATCH +h chathistory #c",
      "@batch=h;msgid=ml;time=2026-11-28T10:00:05.000Z BATCH +m draft/multiline #c",
      "@batch=m :a!a@h PRIVMSG #c :part A",
      "@batch=m :a!a@h PRIVMSG #c :part B",
      "BATCH -m",
      "BATCH -h",
    );
    const b = closed[0];
    if (!b) throw new Error("no batch");
    expect(historyMessages(b).map((m) => [m.msgid, m.time])).toEqual([["ml", Date.UTC(2026, 10, 28, 10, 0, 5)]]);
  });

  test("ZNC's znc.in/playback batch gives History messages too", () => {
    const { feed, closed } = setup();
    feed(
      "BATCH +z znc.in/playback #honk",
      "@batch=z;time=2026-11-28T10:00:00.000Z :x!x@h PRIVMSG #honk :\x01ACTION is back",
      "BATCH -z",
    );
    const b = closed[0];
    if (!b) throw new Error("no batch");
    // No closing \x01 (#172): still an ACTION.
    expect(historyMessages(b)[0]?.view).toMatchObject({ type: "privmsg", ctcp: { command: "ACTION", text: "is back" } });
  });
});

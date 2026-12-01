import { describe, expect, test } from "bun:test";
import { fakeClock } from "../../fakeClock.ts";
import { feeder } from "./testing.ts";
import { batchOf, DEFAULT_LIMITS, historyOf, linesOf, Stream, type Incoming, type StreamLimits } from "./stream.ts";

function setup(limits: StreamLimits = DEFAULT_LIMITS) {
  const clock = fakeClock(1000);
  const bugs: unknown[] = [];
  const s = new Stream(clock.now, (e) => bugs.push(e), limits);
  const seen: Incoming[] = [];
  s.listen((i) => seen.push(i));
  const feed = feeder(s);
  /** One word per delivery: "PRIVMSG[chathistory]", or "closed chathistory 3". */
  const show = () =>
    seen.map((i) =>
      i.kind === "line"
        ? `${i.msg.command}${i.batch ? `[${i.batch.type}]` : ""}`
        : `closed ${i.batch.type}${i.batch.incomplete ? " incomplete" : ""} ${[...linesOf(i.batch)].length}`,
    );
  return { clock, s, seen, feed, show, bugs };
}

describe("Stream", () => {
  test("every line at once, in order; nested batches; the closed batch carries the tree", () => {
    const { feed, show, seen } = setup();
    feed(
      "@label=L1 BATCH +a labeled-response",
      "@batch=a BATCH +b chathistory #c",
      "@batch=b PRIVMSG #c :one",
      "@batch=b BATCH +m draft/multiline #c",
      "@batch=m PRIVMSG #c :A",
      "@batch=m PRIVMSG #c :B",
      "BATCH :-m",
      "BATCH -b",
      "BATCH -a",
    );
    expect(show()).toEqual([
      "BATCH",
      "BATCH[labeled-response]",
      "PRIVMSG[chathistory]",
      "BATCH[chathistory]",
      "PRIVMSG[draft/multiline]",
      "PRIVMSG[draft/multiline]",
      // A "BATCH -ref" line has no batch tag of its own, so it is a plain line.
      "BATCH",
      "closed draft/multiline 2",
      "BATCH",
      "closed chathistory 3",
      "BATCH",
      "closed labeled-response 3",
    ]);
    const inner = seen[4];
    if (!inner) throw new Error("no fifth delivery");
    expect(batchOf(inner, "chathistory")?.params).toEqual(["#c"]);
    expect(batchOf(inner, "labeled-response")?.tags.get("label")).toBe("L1");
    expect(historyOf(inner)?.type).toBe("chathistory");
  });

  test("an unknown batch type (netsplit) streams live; nothing is held", () => {
    const { feed, show } = setup();
    feed("BATCH +n netsplit a b", "@batch=n QUIT :a b", "PRIVMSG #c :live");
    expect(show()).toEqual(["BATCH", "QUIT[netsplit]", "PRIVMSG"]);
  });

  test("a line with an unknown ref is a plain line", () => {
    const { feed, show } = setup();
    feed("@batch=zz PRIVMSG #c :orphan", "BATCH -zz");
    expect(show()).toEqual(["PRIVMSG", "BATCH"]);
  });

  test("idle for 60 s: closed as incomplete by sweep; its later lines stay History until BATCH -ref (#167)", () => {
    const { feed, show, clock, s, seen } = setup();
    feed("BATCH +h chathistory #c", "@batch=h BATCH +m draft/multiline #c", "@batch=m PRIVMSG #c :A");
    clock.advance(59_999);
    s.sweep();
    expect(s.openBatches).toBe(2);
    clock.advance(1);
    s.sweep();
    feed("@batch=m PRIVMSG #c :B", "BATCH -m", "BATCH -h", "@batch=h PRIVMSG #c :after");
    expect(show()).toEqual([
      "BATCH",
      "BATCH[chathistory]",
      "PRIVMSG[draft/multiline]",
      "closed draft/multiline incomplete 1",
      "closed chathistory incomplete 1",
      "PRIVMSG[draft/multiline]",
      "BATCH",
      "BATCH",
      // After its BATCH -ref the ref is forgotten: ZNC uses refs again.
      "PRIVMSG",
    ]);
    const late = seen[5];
    if (!late) throw new Error("no sixth delivery");
    expect(historyOf(late)?.type).toBe("chathistory");
  });

  test("over the line limit: closed as incomplete, nothing lost; its later lines stay History until BATCH -ref", () => {
    const { feed, show, seen } = setup({ ...DEFAULT_LIMITS, maxLines: 3 });
    feed("BATCH +h chathistory #c", ...[1, 2, 3, 4, 5].map((i) => `@batch=h PRIVMSG #c :${i}`));
    feed("@batch=h BATCH +m draft/multiline #c", "@batch=m PRIVMSG #c :A", "BATCH -m", "BATCH -h");
    expect(show()).toEqual([
      "BATCH",
      "PRIVMSG[chathistory]",
      "PRIVMSG[chathistory]",
      "PRIVMSG[chathistory]",
      "PRIVMSG[chathistory]",
      "closed chathistory incomplete 4",
      "PRIVMSG[chathistory]",
      "BATCH[chathistory]",
      "PRIVMSG[draft/multiline]",
      "BATCH",
      "BATCH",
    ]);
    expect(seen.filter((i) => i.kind === "line" && i.msg.command === "PRIVMSG").every((i) => historyOf(i))).toBe(true);
  });

  test("nested past maxDepth: the root closes as incomplete, and deeper refs stay History (#386)", () => {
    const { feed, show, s, seen } = setup({ ...DEFAULT_LIMITS, maxDepth: 3 });
    feed("BATCH +a1 chathistory #c", "@batch=a1 BATCH +a2 t", "@batch=a2 BATCH +a3 t");
    expect(s.openBatches).toBe(3);
    feed("@batch=a3 BATCH +a4 t");
    expect(s.openBatches).toBe(0);
    expect(show().at(-1)).toBe("closed chathistory incomplete 0");
    // Deeper still: each new ref stands for a4, so the parent chain stops growing.
    for (let i = 5; i < 20_000; i++) feed(`@batch=a${i - 1} BATCH +a${i} t`);
    feed("@batch=a19999 PRIVMSG #c :deep");
    const deep = seen.at(-1);
    expect(deep?.kind === "line" && historyOf(deep)?.type).toBe("chathistory");
    expect(deep?.batch?.ref).toBe("a4");
  });

  test("100,000 nested batches neither freeze honk nor overflow the stack on a disconnect (#386)", () => {
    const { feed, s, bugs } = setup();
    feed("BATCH +a0 chathistory #c");
    for (let i = 1; i < 100_000; i++) feed(`@batch=a${i - 1} BATCH +a${i} t`);
    expect(() => s.reset()).not.toThrow();
    expect(bugs).toEqual([]);
  });

  test("BATCH lines inside a root count toward its line limit (#386)", () => {
    const { feed, s } = setup({ ...DEFAULT_LIMITS, maxLines: 3 });
    feed("BATCH +r t", ...[1, 2, 3].map((i) => `@batch=r BATCH +i${i} t`));
    expect(s.openBatches).toBe(4);
    feed("@batch=r BATCH +i4 t");
    expect(s.openBatches).toBe(0);
  });

  test("a root closed by its own tagged BATCH -ref at the line limit closes once", () => {
    const { feed, show } = setup({ ...DEFAULT_LIMITS, maxLines: 3 });
    feed("BATCH +r chathistory #c", ...[1, 2, 3].map((i) => `@batch=r PRIVMSG #c :${i}`), "@batch=r BATCH -r");
    expect(show().filter((x) => x.startsWith("closed"))).toEqual(["closed chathistory 3"]);
  });

  test("more than 64 open: the oldest root is closed", () => {
    const { feed, seen, clock, s } = setup();
    for (let i = 0; i < 65; i++) {
      feed(`BATCH +r${i} t`);
      clock.advance(1);
    }
    expect(s.openBatches).toBe(64);
    expect(seen.flatMap((i) => (i.kind === "batch" ? [i.batch.ref] : []))).toEqual(["r0"]);
    feed("@batch=r0 PRIVMSG #c :late");
    const late = seen.at(-1);
    expect(late?.kind === "line" && late.batch?.type).toBe("t");
  });

  test("reset (a disconnect) closes every open batch as incomplete", () => {
    const { feed, show, s } = setup();
    feed("BATCH +a chathistory #c", "@batch=a BATCH +b draft/multiline #c");
    s.reset();
    expect(show().slice(2)).toEqual(["closed draft/multiline incomplete 0", "closed chathistory incomplete 0"]);
  });

  test("a listener that throws does not stop the others", () => {
    const { s, feed, seen, bugs } = setup();
    s.listen(() => {
      throw new Error("boom");
    });
    const after: string[] = [];
    s.listen((i) => {
      if (i.kind === "line") after.push(i.msg.params[0] ?? "");
    });
    feed("PING a", "PING b");
    expect(after).toEqual(["a", "b"]);
    expect(seen.length).toBe(2);
    expect(bugs.length).toBe(2);
  });

  test("server-time is used; without it, the time the line came", () => {
    const { feed, seen, clock } = setup();
    clock.advance(Date.UTC(2026, 10, 28, 9) - 1000);
    feed("@time=2026-11-28T10:00:00.000Z PING a", "PING b");
    expect(seen.map((i) => i.kind === "line" && [i.time, i.timeFromServer])).toEqual([
      [Date.UTC(2026, 10, 28, 10), true],
      [Date.UTC(2026, 10, 28, 9), false],
    ]);
  });

  test("a server-time more than an hour ahead gives the time the line came (#230)", () => {
    const { feed, seen, clock } = setup();
    clock.advance(Date.UTC(2026, 10, 28, 10) - 1000);
    feed("@time=2099-01-01T00:00:00.000Z PING a", "@time=2026-11-28T10:59:00.000Z PING b");
    expect(seen.map((i) => i.kind === "line" && [i.time, i.timeFromServer, i.serverTime])).toEqual([
      [Date.UTC(2026, 10, 28, 10), false, Date.UTC(2099, 0, 1)],
      // Up to an hour ahead is a clock a little off, and stays the server's.
      [Date.UTC(2026, 10, 28, 10, 59), true, undefined],
    ]);
  });

  test("a time tag that is not the server-time format gives the time the line came (#234)", () => {
    const { feed, seen, clock } = setup();
    clock.advance(Date.UTC(2026, 10, 28, 10) - 1000);
    // Date.parse would read the first as local time.
    feed("@time=2026-11-28T09:00:00 PING a", "@time=garbage PING b");
    expect(seen.map((i) => i.kind === "line" && [i.time, i.timeFromServer])).toEqual([
      [Date.UTC(2026, 10, 28, 10), false],
      [Date.UTC(2026, 10, 28, 10), false],
    ]);
  });

  test("ZNC: a ref is forgotten when its batch closes, since ZNC uses the same md5 ref again", () => {
    const { feed, show } = setup();
    const ref = "4f7be0b24b4ddcaf0a5e804e321f233f";
    feed(`BATCH +${ref} znc.in/playback #honk`, `@batch=${ref} PRIVMSG #honk :a`, `BATCH -${ref}`);
    feed(`BATCH +${ref} znc.in/playback #honk`, `@batch=${ref} PRIVMSG #honk :b`, `BATCH -${ref}`);
    expect(show().filter((x) => x.startsWith("closed"))).toEqual(["closed znc.in/playback 1", "closed znc.in/playback 1"]);
  });
});

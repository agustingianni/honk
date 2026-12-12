import { describe, expect, test } from "bun:test";
import { fakeClock } from "../fakeClock.ts";
import { LogScheduler, type ScheduledLog } from "./scheduler.ts";

/** A Log that takes `ms` to write, and records what it did in `events`. */
function fakeLog(name: string, events: string[], ms = 0): ScheduledLog & { uncheckpointed: number } {
  return {
    uncheckpointed: 0,
    writeSome() {
      const end = performance.now() + ms;
      while (performance.now() < end) {
        // Busy, as a SQLite write is.
      }
      events.push(`flush ${name}`);
    },
    checkpoint() {
      events.push(`checkpoint ${name}`);
      this.uncheckpointed = 0;
    },
  };
}

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("LogScheduler", () => {
  test("writes the Logs that asked, in the order they asked, once each", async () => {
    const events: string[] = [];
    const s = new LogScheduler({ checkpointEveryMs: 60_000 });
    const [a, b] = [fakeLog("a", events), fakeLog("b", events)];
    s.add(a);
    s.add(b);
    s.request(b);
    s.request(a);
    s.request(b);
    expect(events).toEqual([]);
    await turn();
    expect(events).toEqual(["flush b", "flush a"]);
    s.remove(a);
    s.remove(b);
  });

  test("stops a turn after its slice and goes on in the next turn", async () => {
    const events: string[] = [];
    const s = new LogScheduler({ sliceMs: 4, checkpointEveryMs: 60_000 });
    const logs = ["a", "b", "c"].map((n) => fakeLog(n, events, 5));
    for (const log of logs) {
      s.add(log);
      s.request(log);
    }
    await turn();
    expect(events).toEqual(["flush a"]);
    await turn();
    await turn();
    expect(events).toEqual(["flush a", "flush b", "flush c"]);
    expect(s.stats.flushes).toBe(3);
    for (const log of logs) s.remove(log);
  });

  test("a removed Log is not written or checkpointed", async () => {
    const events: string[] = [];
    const clock = fakeClock();
    const s = new LogScheduler({ clock, checkpointEveryMs: 5, checkpointAfterLines: 10 });
    const [a, b] = [fakeLog("a", events), fakeLog("b", events)];
    s.add(a);
    s.add(b);
    a.uncheckpointed = 50;
    b.uncheckpointed = 20;
    s.request(a);
    s.remove(a);
    await turn();
    for (let i = 0; i < 6; i++) clock.advance(5);
    s.remove(b);
    expect(events).toEqual(["checkpoint b"]);
  });

  test("checkpoints the Log that wrote the most, once it wrote enough", () => {
    const events: string[] = [];
    const clock = fakeClock();
    const s = new LogScheduler({ clock, checkpointEveryMs: 5, checkpointAfterLines: 100 });
    const a = fakeLog("a", events);
    const b = fakeLog("b", events);
    const c = fakeLog("c", events);
    for (const log of [a, b, c]) s.add(log);
    a.uncheckpointed = 150;
    b.uncheckpointed = 300;
    c.uncheckpointed = 99;
    clock.advance(4);
    expect(events).toEqual([]);
    clock.advance(1);
    expect(events).toEqual(["checkpoint b"]);
    for (let i = 0; i < 5; i++) clock.advance(5);
    // c stays under the threshold.
    expect(events).toEqual(["checkpoint b", "checkpoint a"]);
    for (const log of [a, b, c]) s.remove(log);
    // With no Log left, the timer is gone.
    expect(clock.active()).toBe(0);
  });

  test("a Log that throws does not stop the others", async () => {
    const events: string[] = [];
    const bugs: string[] = [];
    const s = new LogScheduler({ onBug: (e) => bugs.push((e as Error).message) });
    const bad: ScheduledLog = { uncheckpointed: 0, writeSome() { throw new Error("boom"); }, checkpoint() {} };
    const good = fakeLog("good", events);
    s.add(bad);
    s.add(good);
    s.request(bad);
    s.request(good);
    await turn();
    expect(bugs).toEqual(["boom"]);
    expect(events).toEqual(["flush good"]);
    // And later requests still run.
    s.request(good);
    await turn();
    expect(events).toEqual(["flush good", "flush good"]);
    s.remove(bad);
    s.remove(good);
  });
});

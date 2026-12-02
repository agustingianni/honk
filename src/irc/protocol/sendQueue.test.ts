import { describe, expect, test } from "bun:test";
import { fakeClock } from "../../fakeClock.ts";
import { SendQueue, type Window } from "./sendQueue.ts";

type Clock = ReturnType<typeof fakeClock>;

/** Moves the clock in steps, so each timer runs at its own time. */
function advance(clock: Clock, ms: number, step = 100): void {
  for (let t = 0; t < ms; t += step) clock.advance(Math.min(step, ms - t));
}

const tick = () => Promise.resolve();

describe("SendQueue bucket", () => {
  test("a burst of 5, then 1 per second; immediate skips it; user before background", () => {
    const clock = fakeClock();
    const out: [number, string][] = [];
    const q = new SendQueue((l) => out.push([clock.now(), l]), clock, new AbortController().signal, {
      burst: 5,
      perSecond: 1,
    });
    for (let i = 0; i < 7; i++) q.push(`u${i}`, "user");
    q.push("bg", "background");
    q.push("u7", "user");
    q.push("PONG x", "immediate");
    advance(clock, 10_000);
    expect(out).toEqual([
      [0, "u0"],
      [0, "u1"],
      [0, "u2"],
      [0, "u3"],
      [0, "u4"],
      [0, "PONG x"],
      [1000, "u5"],
      [2000, "u6"],
      [3000, "u7"],
      [4000, "bg"],
    ]);
  });

  test("50 lines take 45 s", () => {
    const clock = fakeClock();
    const out: number[] = [];
    const q = new SendQueue(() => out.push(clock.now()), clock, new AbortController().signal, { burst: 5, perSecond: 1 });
    for (let i = 0; i < 50; i++) q.push("x", "user");
    advance(clock, 100_000);
    expect(out.at(-1)).toBe(45_000);
  });

  test("SAFERATE turns it off", () => {
    const clock = fakeClock();
    const out: string[] = [];
    const q = new SendQueue((l) => out.push(l), clock, new AbortController().signal, { burst: 1, perSecond: 1 });
    q.push("a", "user");
    q.push("b", "user");
    q.setRate(undefined);
    expect(out).toEqual(["a", "b"]);
  });

  test("a group needs one token to start and spends one per line, but leaves no debt", () => {
    const clock = fakeClock();
    const out: [number, string][] = [];
    const q = new SendQueue((l) => out.push([clock.now(), l]), clock, new AbortController().signal, { burst: 2, perSecond: 1 });
    q.push("a", "user");
    q.pushGroup(["B1", "B2", "B3"], "user");
    q.push("c", "user");
    advance(clock, 10_000);
    expect(out).toEqual([
      [0, "a"],
      [0, "B1"],
      [0, "B2"],
      [0, "B3"],
      [1000, "c"],
    ]);
  });

  test("abort cancels the timer; clear drops what is queued", () => {
    const clock = fakeClock();
    const ac = new AbortController();
    const q = new SendQueue(() => {}, clock, ac.signal, { burst: 1, perSecond: 1 });
    q.push("a", "user");
    q.push("b", "user");
    expect(clock.active()).toBe(1);
    ac.abort();
    expect(clock.active()).toBe(0);
    expect(q.clear()).toBe(1);
  });
});

describe("SendQueue window", () => {
  const setup = (window: Window = { bytes: 100, lines: 3 }) => {
    const clock = fakeClock();
    const out: string[] = [];
    const q = new SendQueue((l) => out.push(l), clock, new AbortController().signal, undefined, window);
    return { clock, out, q };
  };

  test("at most `lines` unconfirmed: a marker, then the rest after its PONG", async () => {
    const { out, q } = setup();
    for (let i = 0; i < 5; i++) q.push(`L${i}`, "user");
    expect(out).toEqual(["L0", "L1", "L2", "PING :honk-w1"]);
    q.pong("honk-w1");
    await tick();
    expect(out.slice(4)).toEqual(["L3", "L4", "PING :honk-w2"]);
    expect(q.inFlight).toEqual({ bytes: 8, lines: 2 });
    q.pong("honk-w2");
    expect(q.inFlight).toEqual({ bytes: 0, lines: 0 });
  });

  test("bytes count too; one line bigger than the window still goes, alone", async () => {
    const { out, q } = setup({ bytes: 100, lines: 10 });
    q.push("x".repeat(60), "user");
    q.push("y".repeat(60), "user");
    expect(out.length).toBe(2); // x, then a marker
    q.push("z".repeat(200), "user");
    q.pong("honk-w1");
    expect(out.map((l) => l[0])).toEqual(["x", "P", "y", "P"]);
    q.pong("honk-w2");
    await tick();
    expect(out.slice(-2).map((l) => l[0])).toEqual(["z", "P"]);
  });

  test("one marker per burst, also when the window is not full", async () => {
    const { out, q } = setup();
    q.push("a", "user");
    q.push("b", "user");
    await tick();
    expect(out).toEqual(["a", "b", "PING :honk-w1"]);
  });

  test("a group (a draft/multiline batch) goes out whole: no marker inside, even past the window", async () => {
    const { out, q } = setup({ bytes: 100, lines: 3 });
    q.push("a", "user");
    q.pushGroup(["B1", "B2", "B3", "B4", "B5"], "user");
    expect(out).toEqual(["a", "PING :honk-w1"]);
    q.pong("honk-w1");
    await tick();
    expect(out.slice(2)).toEqual(["B1", "B2", "B3", "B4", "B5", "PING :honk-w2"]);
    expect(q.inFlight).toEqual({ bytes: 20, lines: 5 });
  });

  test("a batch waits for the PONG of the batch before, then 5 s more; a typed line waits behind it", async () => {
    // UnrealIRCd charges a batch up to 15 s of fake lag and lets a client run 10 s ahead.
    // Sent right after the PONG, the next batch's PONG came 15 s later: honk's delivery
    // check took the link for dead.
    const { clock, out, q } = setup({ bytes: 1000, lines: 20 });
    q.pushGroup(["A1", "A2"], "user");
    // Another batch, of the same paste or not.
    q.pushGroup(["B1", "B2"], "user");
    q.push("typed", "user");
    await tick();
    expect(out).toEqual(["A1", "A2", "PING :honk-w1"]);
    advance(clock, 7_000);
    expect(out).toHaveLength(3);
    q.pong("honk-w1");
    advance(clock, 4_900);
    expect(out).toHaveLength(3);
    advance(clock, 200);
    await tick();
    expect(out.slice(3)).toEqual(["B1", "B2", "typed", "PING :honk-w2"]);
  });

  test("a batch after plain lines does not wait", async () => {
    const { out, q } = setup({ bytes: 1000, lines: 20 });
    q.push("a", "user");
    q.pong("honk-w1");
    q.pushGroup(["B1", "B2"], "user");
    expect(out).toEqual(["a", "B1", "B2"]);
  });

  test("immediate lines skip the window", () => {
    const { out, q } = setup({ bytes: 10, lines: 1 });
    q.push("a", "user");
    q.push("b", "user");
    q.push("PONG x", "immediate");
    expect(out).toEqual(["a", "PING :honk-w1", "PONG x"]);
  });
});

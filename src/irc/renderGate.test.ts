import { describe, expect, test } from "bun:test";
import { fakeClock } from "../fakeClock.ts";
import { BURST_RENDER_MS, RenderGate } from "./renderGate.ts";

/** A gate on a fake clock, and how many renders ran. */
function setup() {
  const clock = fakeClock(1000);
  let renders = 0;
  const gate = new RenderGate(() => renders++, clock);
  return { gate, clock, renders: () => renders };
}

const microtasks = () => new Promise<void>((r) => queueMicrotask(r));

describe("RenderGate", () => {
  test("coalesces the requests of one tick into one render, in a microtask", async () => {
    const t = setup();
    t.gate.request();
    t.gate.request();
    expect(t.renders()).toBe(0);
    await microtasks();
    expect(t.renders()).toBe(1);
    t.gate.request();
    await microtasks();
    expect(t.renders()).toBe(2);
  });

  test("during a burst, a render waits until BURST_RENDER_MS after the last one", async () => {
    const t = setup();
    t.gate.request();
    await microtasks();
    t.gate.burst(true);
    t.clock.advance(BURST_RENDER_MS - 1);
    t.gate.request(true);
    await microtasks();
    expect(t.renders()).toBe(1);
    t.clock.advance(1);
    expect(t.renders()).toBe(2);
  });

  test("during a burst, a render long after the last one runs at once", async () => {
    const t = setup();
    t.gate.burst(true);
    t.gate.request(true);
    await microtasks();
    expect(t.renders()).toBe(1);
  });

  test("during a burst, a render for anything but lines never waits, and runs a held one at once", async () => {
    const t = setup();
    t.gate.request();
    await microtasks();
    t.gate.burst(true);
    t.gate.request();
    await microtasks();
    expect(t.renders()).toBe(2);
    t.gate.request(true);
    await microtasks();
    expect(t.renders()).toBe(2);
    t.gate.request();
    await microtasks();
    expect(t.renders()).toBe(3);
    t.clock.advance(BURST_RENDER_MS);
    expect(t.renders()).toBe(3);
  });

  test("the end of the burst runs a held render at once; another burst still holds it", async () => {
    const t = setup();
    t.gate.request();
    await microtasks();
    t.gate.burst(true);
    t.gate.burst(true);
    t.gate.request(true);
    t.gate.burst(false);
    await microtasks();
    expect(t.renders()).toBe(1);
    t.gate.burst(false);
    await microtasks();
    expect(t.renders()).toBe(2);
    t.clock.advance(BURST_RENDER_MS);
    expect(t.renders()).toBe(2);
  });
});

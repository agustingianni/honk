import { describe, expect, test } from "bun:test";
import { BURST_RENDER_MS, RenderGate } from "./renderGate.ts";

/** A gate on a clock the test sets, and how many renders ran. */
function setup() {
  let now = 1000;
  let renders = 0;
  const gate = new RenderGate(
    () => renders++,
    () => now,
  );
  return {
    gate,
    renders: () => renders,
    at: (t: number) => (now = t),
  };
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
    t.at(1000 + BURST_RENDER_MS - 1);
    t.gate.request();
    await microtasks();
    expect(t.renders()).toBe(1);
    await Bun.sleep(5);
    expect(t.renders()).toBe(2);
  });

  test("during a burst, a render long after the last one runs at once", async () => {
    const t = setup();
    t.gate.burst(true);
    t.gate.request();
    await microtasks();
    expect(t.renders()).toBe(1);
  });

  test("the end of the burst runs a held render at once; another burst still holds it", async () => {
    const t = setup();
    t.gate.request();
    await microtasks();
    t.gate.burst(true);
    t.gate.burst(true);
    t.gate.request();
    t.gate.burst(false);
    await microtasks();
    expect(t.renders()).toBe(1);
    t.gate.burst(false);
    await microtasks();
    expect(t.renders()).toBe(2);
    await Bun.sleep(BURST_RENDER_MS + 10);
    expect(t.renders()).toBe(2);
  });
});

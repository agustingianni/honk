import { describe, expect, test } from "bun:test";
import { startBell } from "./bell.ts";
import { fakeClock } from "./fakeClock.ts";
import { NOTIFY_COOLDOWN_MS, type MentionEvent } from "./notify.ts";

const mention = (bufferName: string, seen = false): MentionEvent => ({
  serverId: "libera",
  bufferName,
  bufferKind: "channel",
  kind: "message",
  from: "alice",
  text: "goose: ping",
  seen,
});

/**
 * A renderer whose idle() the test resolves, a manager the test sends mentions
 * through, and the bells written. With `fail`, a write throws, as on a closed terminal.
 */
function harness() {
  let finishIdle = () => {};
  const renderer = {
    isDestroyed: false,
    idle: () => new Promise<void>((resolve) => (finishIdle = resolve)),
  };
  let onMention = (_: MentionEvent) => {};
  let onMissed = (_: MentionEvent[]) => {};
  const manager = {
    onMention: (fn: typeof onMention) => ((onMention = fn), () => {}),
    onMissedMentions: (fn: typeof onMissed) => ((onMissed = fn), () => {}),
  };
  const clock = fakeClock();
  const h = {
    renderer,
    clock,
    fail: false,
    /** "bell" in the config, which /reload can change. */
    on: true,
    written: [] as string[],
    mention: (e: MentionEvent) => onMention(e),
    missed: (e: MentionEvent[]) => onMissed(e),
    /** Lets OpenTUI finish its output, then lets the bell's promise run. */
    idle: async () => {
      finishIdle();
      await Bun.sleep(0);
    },
  };
  const writeBell = () => {
    if (h.fail) throw new Error("EIO");
    h.written.push("\x07");
  };
  startBell(renderer as never, manager as never, () => h.on, writeBell, clock);
  return h;
}

describe("startBell", () => {
  test("rings only while it is on, so /reload can turn it off and on", async () => {
    const h = harness();
    h.on = false;
    h.mention(mention("#honk"));
    await h.idle();
    expect(h.written).toEqual([]);
    // Off, it started no cooldown: the next mention in #honk rings at once.
    h.on = true;
    h.mention(mention("#honk"));
    await h.idle();
    expect(h.written).toEqual(["\x07"]);
  });

  test("rings BEL for a mention you did not see, once OpenTUI has written its output", async () => {
    const h = harness();
    h.mention(mention("#honk"));
    expect(h.written).toEqual([]);
    await h.idle();
    expect(h.written).toEqual(["\x07"]);
  });

  test("stays quiet for a line you saw come in", async () => {
    const h = harness();
    h.mention(mention("#honk", true));
    await h.idle();
    expect(h.written).toEqual([]);
  });

  test("rings once for several mentions that arrive before the output is written", async () => {
    const h = harness();
    h.mention(mention("#honk"));
    h.mention(mention("#rust"));
    await h.idle();
    expect(h.written).toEqual(["\x07"]);
  });

  test("rings at most once per buffer in the notification cooldown", async () => {
    const h = harness();
    h.mention(mention("#honk"));
    await h.idle();
    h.mention(mention("#honk"));
    await h.idle();
    h.mention(mention("#rust"));
    await h.idle();
    expect(h.written).toEqual(["\x07", "\x07"]);
    h.clock.advance(NOTIFY_COOLDOWN_MS);
    h.mention(mention("#honk"));
    await h.idle();
    expect(h.written).toEqual(["\x07", "\x07", "\x07"]);
  });

  test("rings once for all the mentions you missed", async () => {
    const h = harness();
    h.missed([mention("#honk"), mention("#rust"), mention("#rust")]);
    await h.idle();
    expect(h.written).toEqual(["\x07"]);
  });

  test("a write that fails does not throw, and the next mention rings again", async () => {
    const h = harness();
    h.fail = true;
    h.mention(mention("#honk"));
    await h.idle();
    h.fail = false;
    h.mention(mention("#rust"));
    await h.idle();
    expect(h.written).toEqual(["\x07"]);
  });

  test("writes nothing once the renderer is gone", async () => {
    const h = harness();
    h.mention(mention("#honk"));
    h.renderer.isDestroyed = true;
    await h.idle();
    expect(h.written).toEqual([]);
  });
});

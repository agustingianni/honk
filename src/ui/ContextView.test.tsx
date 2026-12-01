import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { firstLineNumber, storedLine } from "../testFixtures.ts";
import { ContextView } from "./ContextView.tsx";
import { manualFrames } from "./smoothScroll.ts";

/**
 * A Context view of 100 Lines, "line 0" to "line 99", 20 rows tall, with the hit on
 * line 49 and the scroll frames run by hand. `top` gives the number of the first Line
 * on screen.
 */
async function renderContext() {
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  const lines = Array.from({ length: 100 }, (_, i) =>
    storedLine({ id: i + 1, kind: "message", nick: "ann", time: noon.getTime(), text: `line ${i}` }),
  );
  const frames = manualFrames();
  const view = await testRender(
    <ContextView
      context={{ serverId: "s", network: "net", buffer: "#honk", bufferKind: "channel", lines, match: 50 }}
      paneWidth={60}
      focused
      onBack={() => {}}
      nickColumnMax={12}
      server={undefined}
      scrollFrames={frames}
    />,
    { width: 60, height: 20 },
  );
  const top = async () => {
    await act(async () => {
      await view.renderOnce();
    });
    return firstLineNumber(view.captureCharFrame());
  };
  const runFrame = () => act(async () => frames.run());
  return { ...view, frames, top, runFrame, destroy: () => act(() => view.renderer.destroy()) };
}

test("a turn of the wheel slides the Context view one row per frame", async () => {
  const view = await renderContext();
  try {
    const start = await view.top();
    await act(async () => {
      await view.mockMouse.scroll(10, 10, "down");
    });
    // One row at once, then one per frame.
    expect(await view.top()).toBe(start + 1);
    await view.runFrame();
    expect(await view.top()).toBe(start + 2);
    await view.runFrame();
    expect(await view.top()).toBe(start + 3);
    expect(view.frames.waiting()).toBe(0);
  } finally {
    await view.destroy();
  }
});

test("PageDown slides the Context view half a screen", async () => {
  const view = await renderContext();
  try {
    const start = await view.top();
    await act(async () => {
      view.mockInput.pressKey("\x1b[6~");
    });
    const tops = [await view.top()];
    await view.frames.runAll(async (run) => {
      await act(async () => run());
      tops.push(await view.top());
    });
    // The 16 rows under the header, halved: 3 at once, then the rest one frame at a time.
    expect(tops.map((t) => t - start)).toEqual([3, 5, 6, 7, 8]);
  } finally {
    await view.destroy();
  }
});

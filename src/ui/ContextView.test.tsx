import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { storedLine } from "../testFixtures.ts";
import { ContextView } from "./ContextView.tsx";
import { manualFrames } from "./wheelScroll.ts";

test("a turn of the wheel slides the Context view one row per frame", async () => {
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
      wheelFrames={frames}
    />,
    { width: 60, height: 20 },
  );
  /** The number in the first "line N" on screen. */
  const top = async () => {
    await act(async () => {
      await view.renderOnce();
    });
    return Number(/line (\d+)/.exec(view.captureCharFrame())?.[1]);
  };
  try {
    const start = await top();
    await act(async () => {
      await view.mockMouse.scroll(10, 10, "down");
    });
    // One row at once, then one per frame.
    expect(await top()).toBe(start + 1);
    await act(async () => frames.run());
    expect(await top()).toBe(start + 2);
    await act(async () => frames.run());
    expect(await top()).toBe(start + 3);
    expect(frames.waiting()).toBe(0);
  } finally {
    await act(() => view.renderer.destroy());
  }
});

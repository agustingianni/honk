import { afterEach, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { cellOf } from "../testFixtures.ts";
import { DOUBLE_CLICK_MS } from "./Clickable.tsx";
import { PasteDialog } from "./PasteDialog.tsx";

let destroy: (() => void) | undefined;
afterEach(() => destroy?.());

/** The dialog for a 7-line paste in a pane `width` cells wide, and what its clicks asked for. */
async function dialog(width: number) {
  const asked: string[] = [];
  const { renderOnce, captureCharFrame, mockMouse, renderer } = await testRender(
    <PasteDialog
      lines={Array.from({ length: 7 }, (_, i) => `line ${i + 1}`)}
      messages={1}
      target="#honk"
      kind="channel"
      width={width}
      onSend={() => asked.push("send")}
      onCancel={() => asked.push("cancel")}
    />,
    { width, height: 20 },
  );
  destroy = () => act(() => renderer.destroy());
  await act(async () => {
    await renderOnce();
  });
  return { screen: captureCharFrame().split("\n"), mockMouse, asked };
}

test("a click on Cancel or Send asks for it, for a phone with no Esc key", async () => {
  const { screen, mockMouse, asked } = await dialog(60);
  const cancel = cellOf(screen, "Esc Cancel");
  await act(() => mockMouse.click(cancel.x, cancel.y));
  // Not as the second press of a double-click, which does nothing.
  await act(() => Bun.sleep(DOUBLE_CLICK_MS));
  const send = cellOf(screen, "Send 7 lines");
  await act(() => mockMouse.click(send.x, send.y));
  expect(asked).toEqual(["cancel", "send"]);
});

test("on a narrow pane, Cancel goes to its own row, whole", async () => {
  const { screen } = await dialog(26);
  const send = cellOf(screen, "Enter Send");
  const cancel = cellOf(screen, "Esc Cancel");
  expect(cancel.y).toBe(send.y + 1);
});

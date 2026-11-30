import { afterEach, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { server as testServer } from "../testFixtures.ts";
import type { ConnectionStatus } from "../types.ts";
import { StatusBar } from "./StatusBar.tsx";

let destroy: (() => void) | undefined;
afterEach(() => destroy?.());

/** The status bar of a server "lab" with the nick goose, as text. */
async function render(status: ConnectionStatus): Promise<string> {
  const width = 100;
  const { renderOnce, captureCharFrame, renderer } = await testRender(
    <StatusBar
      server={testServer("lab", [], { status })}
      width={width}
      sidebarFits
      nicklistFits
      update={null}
    />,
    { width, height: 3 },
  );
  destroy = () => act(() => renderer.destroy());
  await act(async () => {
    await renderOnce();
  });
  return captureCharFrame();
}

test("a connected server shows its nick", async () => {
  expect(await render("connected")).toContain("nick: goose");
});

test("a server honk stopped retrying says so and how to try again, not its nick", async () => {
  const bar = await render("error");
  expect(bar).toContain("stopped, /connect to try again");
  expect(bar).not.toContain("nick:");
});

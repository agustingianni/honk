import { afterEach, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { addBuffer, createBuffer } from "../irc/buffers.ts";
import { bufferKindFor, STATUS_BUFFER } from "../irc/names.ts";
import { allThemes } from "../themes/index.ts";
import type { ServerState } from "../types.ts";
import { Omnibox } from "./Omnibox.tsx";

/** The omnibox's ">" actions, as they show for the buffer on screen. */

let destroy: (() => void) | undefined;
afterEach(() => destroy?.());

/** A connected server "lab" with #rust, kicked or not. */
function lab(kicked: boolean): ServerState {
  const server = {
    id: "lab",
    name: "lab",
    nick: "goose",
    status: "connected",
    casemapping: "rfc1459",
    config: { id: "lab", host: "irc.lab", nick: "goose" },
    buffers: {},
    bufferOrder: [],
  } as unknown as ServerState;
  for (const name of [STATUS_BUFFER, "#rust"]) addBuffer(server, createBuffer(name, bufferKindFor(name)));
  server.buffers["#rust"]!.kicked = kicked;
  return server;
}

/** The screen after typing `query` in the omnibox, with #rust on screen. */
async function actions(server: ServerState, query: string): Promise<string> {
  const themes = allThemes([]);
  const noop = () => {};
  const { renderOnce, captureCharFrame, mockInput, renderer } = await testRender(
    <Omnibox
      servers={[server]}
      active={{ serverId: "lab", buffer: "#rust" }}
      recentKeys={[]}
      width={80}
      onClose={noop}
      onSelectBuffer={noop}
      onOpenDm={noop}
      onRunCommand={noop}
      onRunCommandOn={noop}
      onToggleSidebar={noop}
      onToggleNicklist={noop}
      themes={themes}
      themeId={themes[0]!.id}
      onPreviewTheme={noop}
      onChooseTheme={noop}
      recentActions={{}}
      onActionUsed={noop}
      logSearch={{ off: "not in this test" }}
      onOpenHit={noop}
    />,
    { width: 80, height: 30 },
  );
  destroy = () => act(() => renderer.destroy());
  await act(async () => mockInput.typeText(query));
  await act(async () => {
    await renderOnce();
  });
  return captureCharFrame();
}

test("a kicked channel offers Rejoin, not Set Topic", async () => {
  const screen = await actions(lab(true), ">channel");
  expect(screen).toContain("Channel: Rejoin #rust");
  expect(screen).not.toContain("Channel: Set Topic");
});

test("a channel you are in offers Set Topic, not Rejoin", async () => {
  const screen = await actions(lab(false), ">channel");
  expect(screen).toContain("Channel: Set Topic");
  expect(screen).not.toContain("Rejoin");
});

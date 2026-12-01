import { afterEach, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { server as testServer } from "../testFixtures.ts";
import type { ServerState } from "../types.ts";
import type { Copied } from "./useSelectionCopy.ts";
import { StatusBar } from "./StatusBar.tsx";

let destroy: (() => void) | undefined;
afterEach(() => destroy?.());

/** The status bar of a server "lab" with the nick goose and these fields, as text. */
async function render(
  status: ServerState["status"],
  extra: Partial<ServerState> = {},
  copied: Copied | null = null,
): Promise<string> {
  const width = 100;
  const { renderOnce, captureCharFrame, renderer } = await testRender(
    <StatusBar
      server={testServer("lab", [], { status, ...extra })}
      width={width}
      sidebarFits
      nicklistFits
      pinCount={0}
      copied={copied}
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

test("after a copy, the hints make room for how it went, as Claude Code says it", async () => {
  expect(await render("connected", {}, { result: "copied", chars: 18 })).toContain("copied 18 chars to clipboard");
  expect(await render("connected", {}, { result: "sent", chars: 3 })).toContain("sent 3 chars to the terminal clipboard");
  expect(await render("connected", {}, { result: "failed", chars: 3 })).toContain("could not copy");
});

test("a connected server shows its nick", async () => {
  expect(await render("connected")).toContain("nick: goose");
});

test("a server honk stopped retrying says so and how to reconnect, not its nick", async () => {
  const bar = await render("error");
  expect(bar).toContain("stopped, /connect to reconnect");
  expect(bar).not.toContain("nick:");
});

test("a connecting server says so, not its nick", async () => {
  const bar = await render("connecting");
  expect(bar).toContain("connecting\u2026");
  expect(bar).not.toContain("nick:");
});

test("a reconnecting server shows when it tries again, not its nick", async () => {
  const bar = await render("reconnecting", { reconnectInfo: { attempt: 2, nextRetryAt: Date.now() + 5000 } });
  expect(bar).toMatch(/reconnecting in [45]s \(attempt 2\)/);
  expect(bar).not.toContain("nick:");
});

test("while you are away, the status bar says so after your nick", async () => {
  expect(await render("connected", { away: "lunch" })).toContain("nick: goose  away");
  expect(await render("connected", { away: "" })).toContain("nick: goose  away");
  expect(await render("connected")).not.toContain("away");
});

test("your user modes show after your nick, and nothing when the server has not said them", async () => {
  expect(await render("connected", { userModes: "iw" })).toContain("nick: goose +iw");
  expect(await render("connected", { userModes: "iw", away: "" })).toContain("nick: goose +iw  away");
  expect(await render("connected", { userModes: "" })).not.toContain("goose +");
  expect(await render("connected")).not.toContain("goose +");
});

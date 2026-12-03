/**
 * The user list dims away users (#189): an AWAY or a WHO said so, or, for your own
 * nick, your /away.
 */
import { afterEach, expect, test } from "bun:test";
import { parseColor } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { nickColor, theme } from "../theme.ts";
import type { NickEntry } from "../types.ts";
import { Nicklist } from "./Nicklist.tsx";

let destroy: (() => void) | undefined;
afterEach(() => destroy?.());

/** For each nick in `users`, true if its row shows in the dim color. */
async function dimmed(users: NickEntry[], myAway: boolean): Promise<Record<string, boolean>> {
  const { renderOnce, captureSpans, renderer } = await testRender(
    <Nicklist width={20} users={users} myNick="goose" myAway={myAway} casemapping="rfc1459" onSelectUser={() => {}} />,
    { width: 20, height: 10 },
  );
  destroy = () => act(() => renderer.destroy());
  await act(async () => {
    await renderOnce();
  });
  const spans = captureSpans().lines.flatMap((l) => l.spans);
  const out: Record<string, boolean> = {};
  for (const u of users) {
    const span = spans.find((sp) => sp.text.trim() === u.nick);
    out[u.nick] = span?.fg.equals(parseColor(theme.fgDim)) === true;
  }
  return out;
}

test("an away user is dimmed, the others keep their color", async () => {
  const users: NickEntry[] = [
    { prefix: "@", nick: "alice", away: true },
    { prefix: "", nick: "bob" },
    { prefix: "", nick: "goose" },
  ];
  expect(await dimmed(users, false)).toEqual({ alice: true, bob: false, goose: false });
  // bob is not drawn in the dim color by chance.
  expect(parseColor(nickColor("bob")).equals(parseColor(theme.fgDim))).toBe(false);
});

test("your own nick is dimmed while you are away", async () => {
  const users: NickEntry[] = [
    { prefix: "", nick: "bob" },
    { prefix: "", nick: "goose" },
  ];
  expect(await dimmed(users, true)).toEqual({ bob: false, goose: true });
});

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

/** The rows of a user list 16 cells wide, trimmed, with no trailing blank rows. */
async function listRows(users: NickEntry[]): Promise<string[]> {
  const { renderOnce, captureCharFrame, renderer } = await testRender(
    <Nicklist width={16} users={users} myNick="goose" myAway={false} casemapping="rfc1459" onSelectUser={() => {}} />,
    { width: 16, height: 12 },
  );
  destroy = () => act(() => renderer.destroy());
  await act(async () => {
    await renderOnce();
  });
  const rows = captureCharFrame().split("\n").map((row) => row.trimEnd());
  while (rows.at(-1) === "") rows.pop();
  return rows;
}

test("bots get their own section under the people, an ops bot keeps its @", async () => {
  // In the order UserLists sorts them: the bots last.
  const users: NickEntry[] = [
    { prefix: "@", nick: "alice" },
    { prefix: "", nick: "goose" },
    { prefix: "@", nick: "ChanServ", bot: true },
    { prefix: "", nick: "ci", bot: true },
  ];
  expect(await listRows(users)).toEqual([
    "",
    "  USERS (2)",
    "",
    " @alice",
    "  goose",
    "",
    "  BOTS (2)",
    " @ChanServ",
    "  ci",
  ]);
});

test("a channel of only bots says no users, then lists the bots", async () => {
  const users: NickEntry[] = [{ prefix: "", nick: "ci", bot: true }];
  expect(await listRows(users)).toEqual(["", "  USERS (0)", "", "  No users", "", "  BOTS (1)", "  ci"]);
});

test("a channel with no bots has no BOTS header", async () => {
  const rows = await listRows([{ prefix: "", nick: "goose" }]);
  expect(rows.some((row) => row.includes("BOTS"))).toBe(false);
});

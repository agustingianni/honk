/**
 * Bots (#378): a gear before a bot's nick on its Lines, "[b]" in ASCII mode, and their
 * own section under the people in the user list.
 */
import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { FakeIrcd } from "../dev/fakeircd/server.ts";
import { until } from "../dev/fakeircd/testing.ts";
import { IrcManager } from "./irc/manager.ts";
import { renderApp } from "./testApp.tsx";
import { usersCount } from "./ui/display.ts";
import { applyGlyphs } from "./ui/glyphs.ts";
import { findBuffer } from "./irc/buffers.ts";

let irc: FakeIrcd;
let manager: IrcManager;
let destroy: (() => void) | undefined;

afterEach(async () => {
  destroy?.();
  destroy = undefined;
  applyGlyphs(false);
  manager?.disconnectAll();
  await irc?.stop();
});

/**
 * #honk after a line from the bot ci and one from alice: the two chat rows from their
 * time on, the time as "hh:mm", and the user list from its header down.
 */
async function botScreen(ascii: boolean): Promise<{ chat: string[]; users: string[] }> {
  applyGlyphs(ascii);
  irc = await FakeIrcd.start();
  irc.setUsers("#honk", ["alice", "ci"]);
  manager = new IrcManager();
  manager.addServer({
    id: "fake",
    name: "fake",
    host: "127.0.0.1",
    port: irc.port,
    tls: false,
    nick: "goose",
    channels: ["#honk"],
    autoConnect: false,
  });
  await manager.connectServer("fake");
  const honk = () => findBuffer(manager.getSnapshot().servers[0], "#honk");
  await until(() => honk()?.users.length === 3);
  irc.sendRaw("@bot :ci!c@host PRIVMSG #honk :build passed");
  irc.sendRaw(":alice!a@host PRIVMSG #honk :nice");
  await until(() => honk()?.messages.some((m) => m.text === "nice") === true);
  await act(async () => manager.setActive("fake", "#honk"));
  const app = await renderApp({ off: "no log in this test" }, manager);
  destroy = app.destroy;
  const rows = (await app.screenUntil((s) => s.includes("nice"))).split("\n");
  const header = rows.findIndex((row) => row.includes("USERS ("));
  const column = rows[header]!.indexOf("USERS (");
  const chat = rows
    .map((row) => row.slice(0, column))
    .filter((row) => row.includes("build passed") || row.includes("nice"))
    .map((row) => row.slice(row.search(/\d\d:\d\d/)).replace(/\d\d:\d\d/, "hh:mm").trimEnd());
  // The rows under the header, blank ones too: the bots' section starts after one.
  const users = rows
    .slice(header)
    .map((row) => row.slice(column).trim())
    .slice(0, 7);
  return { chat, users };
}

test("a bot gets a gear before its nick on its Line, and its own section in the user list", async () => {
  expect(await botScreen(false)).toEqual({
    chat: ["hh:mm     ⚙\uFE0E ci │ build passed", "hh:mm    alice │ nice"],
    users: ["USERS (2)", "", "alice", "goose", "", "BOTS (1)", "ci"],
  });
});

test("in ASCII mode, the mark is [b]", async () => {
  expect(await botScreen(true)).toEqual({
    chat: ["hh:mm    [b]ci | build passed", "hh:mm    alice | nice"],
    users: ["USERS (2)", "", "alice", "goose", "", "BOTS (1)", "ci"],
  });
});

test("the title bar counts users and bots apart, as the user list does", () => {
  expect(usersCount([{}, {}, {}])).toBe("3 users");
  expect(usersCount([{}, {}, { bot: true }])).toBe("2 users, 1 bot");
  expect(usersCount([{}, { bot: true }, { bot: true }])).toBe("1 user, 2 bots");
});

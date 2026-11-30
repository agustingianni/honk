import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { FakeIrcd } from "../dev/fakeircd/server.ts";
import { until } from "../dev/fakeircd/testing.ts";
import { IrcManager } from "./irc/manager.ts";
import { renderApp } from "./testApp.tsx";

let irc: FakeIrcd;
let manager: IrcManager;
let destroy: (() => Promise<void>) | undefined;

afterEach(async () => {
  await destroy?.();
  destroy = undefined;
  manager?.disconnectAll();
  await irc?.stop();
});

/**
 * The column of the user list header. The list is on the right edge of the
 * screen, so a smaller column is a wider list.
 */
function userListLeft(screen: string): number {
  const at = screen.split("\n").map((l) => l.indexOf("USERS (")).find((i) => i >= 0);
  expect(at).toBeDefined();
  return at!;
}

test("the user list grows when a long nick joins, keeps its width when it leaves, and fits again after a buffer switch", async () => {
  irc = await FakeIrcd.start({ network: "alpha" });
  irc.setUsers("#a", ["al", "bo"]);
  irc.setUsers("#b", ["cy"]);
  manager = new IrcManager();
  manager.addServer({
    id: "alpha",
    name: "alpha",
    host: "127.0.0.1",
    port: irc.port,
    tls: false,
    nick: "goose",
    channels: ["#a", "#b"],
    autoConnect: false,
  });
  await manager.connectServer("alpha");
  const usersOf = (name: string) => manager.getSnapshot().servers[0]?.buffers[name]?.users.length ?? 0;
  await until(() => usersOf("#a") === 3 && usersOf("#b") === 2);
  await act(async () => manager.setActive("alpha", "#a"));
  const app = await renderApp({ off: "no log in this test" }, manager);
  destroy = app.destroy;
  /** Renders until the user list shows `count` users, while the IRC side catches up. */
  const leftWith = async (count: number) => {
    for (let i = 0; i < 100; i++) {
      const screen = await app.screen();
      if (screen.includes(`USERS (${count})`)) return userListLeft(screen);
      await act(async () => {
        await Bun.sleep(20);
      });
    }
    throw new Error(`the user list never showed ${count} users`);
  };

  const narrow = await leftWith(3);
  irc.join("fernando_cutss_long", "#a");
  const wide = await leftWith(4);
  expect(wide).toBeLessThan(narrow);

  // The long nick leaves: the list keeps its width, so the chat text does not move.
  irc.part("fernando_cutss_long", "#a");
  expect(await leftWith(3)).toBe(wide);

  // Another buffer and back: the list fits the users it has now.
  await act(async () => manager.setActive("alpha", "#b"));
  await leftWith(2);
  await act(async () => manager.setActive("alpha", "#a"));
  expect(await leftWith(3)).toBe(narrow);
});

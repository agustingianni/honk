import { afterEach, expect, setSystemTime, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager, sleptBetween } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";

const WOKE = "The computer woke from sleep. Reconnecting...";
let irc: FakeIrcd | undefined;
let m: IrcManager | undefined;

afterEach(async () => {
  setSystemTime();
  m?.disconnectAll();
  await irc?.stop();
});

test("a late check with little CPU time is a sleep; a busy one is not", () => {
  expect(sleptBetween(60_000, 3)).toBe(true);
  expect(sleptBetween(16_000, 7_000)).toBe(true);
  // A busy event loop: as late, but it used the CPU all along.
  expect(sleptBetween(20_000, 19_000)).toBe(false);
  expect(sleptBetween(16_000, 9_000)).toBe(false);
  // On time.
  expect(sleptBetween(5_000, 0)).toBe(false);
});

test("a clock that jumps while the process is idle reconnects", async () => {
  irc = await FakeIrcd.start({ network: "alpha" });
  m = new IrcManager();
  m.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: [], autoConnect: false });
  await m.connectServer("alpha");
  await until(() => m!.getSnapshot().servers[0]?.status === "connected");
  // As after a sleep: the next check finds the clock 20 s ahead.
  setSystemTime(new Date(Date.now() + 20_000));
  const status = () => m!.getSnapshot().servers[0]?.buffers[STATUS_BUFFER]?.messages.map((x) => x.text) ?? [];
  await until(() => status().includes(WOKE), 7_000);
}, 15_000);

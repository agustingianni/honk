import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";

/** The lag to each Server, which the status bar shows (#367). */

let irc: FakeIrcd;
let m: IrcManager;

const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "alpha" });
  // A lag probe every 50 ms, not every 30 s.
  m = new IrcManager({ protocol: { timeouts: { lag: 50 } } });
  m.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: [], autoConnect: false });
  await m.connectServer("alpha");
  await until(() => server().status === "connected");
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

test("the PONG of a lag probe sets the server's lag", async () => {
  await until(() => server().lagMs !== undefined);
  expect(server().lagMs).toBeGreaterThanOrEqual(0);
  // A round trip on this machine: well under 10 s, also when it is slow.
  expect(server().lagMs).toBeLessThan(10_000);
});

test("a lost connection forgets the lag", async () => {
  await until(() => server().lagMs !== undefined);
  irc.drop();
  await until(() => server().status === "reconnecting");
  expect(server().lagMs).toBeUndefined();
  expect(server().lagWaitingSince).toBeUndefined();
});

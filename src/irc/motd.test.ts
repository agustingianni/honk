import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { type MotdStore, unchangedMotdText } from "./motd.ts";
import { STATUS_BUFFER } from "./names.ts";

let irc: FakeIrcd;
let m: IrcManager | undefined;
/** What state.json would keep between runs. */
let saved: Map<string, string>;
const store: MotdStore = { get: (id) => saved.get(id), set: (id, hash) => void saved.set(id, hash) };

const lines = (buffer: string) =>
  m?.getSnapshot().servers.find((s) => s.id === "alpha")?.buffers[buffer]?.messages.map((x) => x.text) ?? [];
const status = () => lines(STATUS_BUFFER);
const motdShown = () => status().some((t) => t.startsWith("- ") || t.startsWith("The message of the day"));

/** Starts honk, as a new run, and waits for `ready`: by default, the MOTD at login. */
async function open(opts: { channels?: string[]; ready?: () => boolean } = {}): Promise<void> {
  m?.disconnectAll();
  m = new IrcManager({ motds: store });
  const { channels = [], ready = motdShown } = opts;
  m.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels, autoConnect: false });
  await m.connectServer("alpha");
  await until(ready);
}

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "alpha" });
  irc.motd = ["Welcome to alpha.", "Be nice."];
  saved = new Map();
  m = undefined;
});

afterEach(async () => {
  m?.disconnectAll();
  await irc.stop();
});

test("the first MOTD shows whole", async () => {
  await open();
  expect(status().filter((t) => t.startsWith("-"))).toEqual(["- Welcome to alpha.", "- Be nice."]);
});

test("the same MOTD at the next start shows as one line", async () => {
  await open();
  await open();
  expect(status()).toContain("The message of the day has not changed (2 lines). /motd shows it.");
  expect(status().some((t) => t.startsWith("- "))).toBe(false);
});

test("a changed MOTD shows whole again", async () => {
  await open();
  irc.motd = ["Welcome to alpha.", "Maintenance on Friday."];
  await open();
  expect(status()).toContain("- Maintenance on Friday.");
  expect(status()).not.toContain(unchangedMotdText(2));
});

test("/motd shows the whole MOTD, even an unchanged one", async () => {
  await open();
  await open();
  m!.setActive("alpha", STATUS_BUFFER);
  m!.handleInput("/motd");
  await until(() => status().includes("- Be nice."));
  expect(status().filter((t) => t.startsWith("-"))).toEqual(["- Welcome to alpha.", "- Be nice."]);
});

test("/motd typed in a channel answers in that channel", async () => {
  await open({ channels: ["#honk"], ready: () => lines("#honk").length > 0 });
  m!.setActive("alpha", "#honk");
  m!.handleInput("/motd");
  await until(() => lines("#honk").includes("- Be nice."));
});

test("/motd on a server with no MOTD says so; at login it says nothing", async () => {
  irc.motd = null;
  await open({ ready: () => m?.getSnapshot().servers[0]?.status === "connected" });
  m!.setActive("alpha", STATUS_BUFFER);
  m!.handleInput("/motd");
  await until(() => status().includes("The server has no message of the day."));
  expect(status().filter((t) => t.includes("message of the day")).length).toBe(1);
});

test("a /motd typed before the 005 lines still shows its answer, when they change the casemapping", async () => {
  irc.motd = null;
  // The test sends the 005 itself, between /motd and its answer.
  irc.sendIsupport = false;
  await open({ ready: () => m?.getSnapshot().servers[0]?.status === "connected" });
  // The 422 of the login is in: a PONG comes after it.
  const pong = irc.waitFor((l) => l.command === "PONG" && l.params.at(-1) === "login-done");
  irc.sendRaw("PING :login-done");
  await pong;
  m!.setActive("alpha", STATUS_BUFFER);
  m!.handleInput("/motd");
  // Sent before fakeircd reads the MOTD, so honk gets it before the 422 that answers.
  irc.sendRaw(":fake.server 005 $NICK CASEMAPPING=ascii :are supported by this server");
  await until(() => status().includes("The server has no message of the day."));
});

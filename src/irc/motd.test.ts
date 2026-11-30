import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { type MotdStore, unchangedMotdText } from "./motd.ts";
import { STATUS_BUFFER } from "./names.ts";

let irc: FakeIrcd;
let m: IrcManager;
/** What state.json would keep between runs. */
let saved: Map<string, string>;
const store: MotdStore = { get: (id) => saved.get(id), set: (id, hash) => void saved.set(id, hash) };

const MOTD = ["Welcome to alpha.", "Be nice."];

const status = () =>
  m.getSnapshot().servers.find((s) => s.id === "alpha")?.buffers[STATUS_BUFFER]?.messages.map((x) => x.text) ?? [];

/** Starts honk, as a new run, and waits for the end of its login. */
async function open(): Promise<void> {
  m?.disconnectAll();
  m = new IrcManager({ motds: store });
  m.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", autoConnect: false });
  await m.connectServer("alpha");
  await until(() => status().some((t) => t.startsWith("- Welcome") || t.startsWith("The message of the day")));
}

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "alpha" });
  irc.motd = MOTD;
  saved = new Map();
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

test("the first MOTD shows whole", async () => {
  await open();
  expect(status().filter((t) => t.startsWith("-"))).toEqual(["- Welcome to alpha.", "- Be nice."]);
});

test("the same MOTD at the next start shows as one line", async () => {
  await open();
  await open();
  expect(status()).toContain(unchangedMotdText(2));
  expect(status().some((t) => t.startsWith("- Welcome"))).toBe(false);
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
  m.setActive("alpha", STATUS_BUFFER);
  m.handleInput("/motd");
  await until(() => status().includes("- Be nice."));
  expect(status().filter((t) => t.startsWith("-"))).toEqual(["- Welcome to alpha.", "- Be nice."]);
});

test("/motd typed in a channel answers in that channel", async () => {
  m = new IrcManager({ motds: store });
  m.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#honk"], autoConnect: false });
  await m.connectServer("alpha");
  const honk = () => m.getSnapshot().servers[0]?.buffers["#honk"]?.messages.map((x) => x.text) ?? [];
  await until(() => honk().length > 0);
  m.setActive("alpha", "#honk");
  m.handleInput("/motd");
  await until(() => honk().includes("- Be nice."));
});

test("/motd on a server with no MOTD says so; at login it says nothing", async () => {
  irc.motd = null;
  m = new IrcManager({ motds: store });
  m.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", autoConnect: false });
  await m.connectServer("alpha");
  await until(() => m.getSnapshot().servers[0]?.status === "connected");
  m.setActive("alpha", STATUS_BUFFER);
  m.handleInput("/motd");
  await until(() => status().includes("The server has no message of the day."));
  expect(status().filter((t) => t.includes("message of the day")).length).toBe(1);
});

test("unchanged MOTD text", () => {
  expect(unchangedMotdText(1)).toBe("The message of the day has not changed (1 line). /motd shows it.");
  expect(unchangedMotdText(35)).toBe("The message of the day has not changed (35 lines). /motd shows it.");
});

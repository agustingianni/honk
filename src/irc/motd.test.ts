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
/** True once honk has its JOIN of #honk: its nick is in the user list. */
const inHonk = () =>
  m?.getSnapshot().servers.find((s) => s.id === "alpha")?.buffers["#honk"]?.users.some((u) => u.nick === "goose") === true;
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
  await open({ channels: ["#honk"], ready: inHonk });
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

/** Sends a MOTD the way a server does, unasked or as the answer to a /motd. */
function sendMotd(...texts: string[]): void {
  irc.sendRaw(":fake.server 375 $NICK :- fake.server Message of the Day -");
  for (const text of texts) irc.sendRaw(`:fake.server 372 $NICK :${text}`);
  irc.sendRaw(":fake.server 376 $NICK :End of /MOTD command.");
}

test("a MOTD starts at its 375, and its empty lines are left out", async () => {
  await open();
  irc.sendRaw(":fake.server 372 $NICK :- A stray line.");
  sendMotd("- A new line.", "", "- The last line.");
  await until(() => status().includes("- The last line."));
  const after = status().slice(status().indexOf("- Be nice.") + 1);
  expect(after).toEqual(["- A new line.", "- The last line."]);
});

test("a 422 nobody asked for says nothing", async () => {
  await open();
  irc.sendRaw(":fake.server 422 $NICK :MOTD File is missing");
  await irc.synced();
  expect(status()).not.toContain("The server has no message of the day.");
});

test("an empty MOTD shows nothing, also when it comes again", async () => {
  irc.motd = [];
  const connected = () => m?.getSnapshot().servers[0]?.status === "connected";
  await open({ ready: connected });
  await open({ ready: connected });
  await irc.synced();
  expect(status().some((t) => t.includes("message of the day"))).toBe(false);
});

test("after /motd has its answer, a MOTD sent later is not an answer: it goes to *status", async () => {
  await open({ channels: ["#honk"], ready: inHonk });
  m!.setActive("alpha", "#honk");
  m!.handleInput("/motd");
  await until(() => lines("#honk").includes("- Be nice."));
  sendMotd("- Welcome to alpha.", "- Be nice.");
  await until(() => status().includes(unchangedMotdText(2)));
  expect(lines("#honk").filter((t) => t === "- Be nice.")).toHaveLength(1);
});

test("after /motd is answered with a 422, a MOTD sent later goes to *status", async () => {
  irc.motd = null;
  await open({ channels: ["#honk"], ready: inHonk });
  m!.setActive("alpha", "#honk");
  m!.handleInput("/motd");
  await until(() => lines("#honk").includes("The server has no message of the day."));
  sendMotd("- Back again.");
  await until(() => status().includes("- Back again."));
  expect(lines("#honk")).not.toContain("- Back again.");
});

test("a /motd cut off by /disconnect is forgotten: the next login's MOTD is not its answer", async () => {
  await open({ channels: ["#honk"], ready: inHonk });
  m!.setActive("alpha", "#honk");
  m!.handleInput("/motd");
  m!.disconnectServer("alpha");
  await m!.connectServer("alpha");
  await until(() => status().includes(unchangedMotdText(2)));
  expect(lines("#honk")).not.toContain("- Be nice.");
});

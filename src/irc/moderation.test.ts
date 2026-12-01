import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";

/** /op, /ban, /kick, /invite and /mode against fakeircd (#175): what goes out, and what shows. */

let irc: FakeIrcd;
let m: IrcManager;

const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
const texts = () => server().buffers["#rust"]?.messages.map((x) => x.text) ?? [];
const users = () => server().buffers["#rust"]?.users.map((u) => u.prefix + u.nick) ?? [];

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "alpha" });
  m = new IrcManager();
  m.addServer({
    id: "alpha",
    name: "alpha",
    host: "127.0.0.1",
    port: irc.port,
    tls: false,
    nick: "goose",
    channels: ["#rust"],
    autoConnect: false,
  });
  await m.connectServer("alpha");
  await until(() => users().includes("goose"));
  m.setActive("alpha", "#rust");
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

/** Runs `command` in #rust and waits for the line it sends. */
async function run(command: string, sent: string): Promise<void> {
  const line = irc.waitFor((l) => l.command === sent);
  m.handleInput(command);
  await line;
}

test("without ops, the server's error shows in the channel, and honk adds no line of its own", async () => {
  const before = texts().length;
  await run("/op bob", "MODE");
  await until(() => texts().length > before);
  expect(texts().slice(before)).toEqual(["You must be a channel operator in #rust to do that."]);
});

test("/op and /voice show as mode Events, and the user list follows", async () => {
  irc.op("#rust", "goose");
  await until(() => users().includes("@goose"));
  await run("/op bob carol", "MODE");
  await until(() => texts().includes("goose sets +oo bob carol"));
  await until(() => users().includes("@bob") && users().includes("@carol"));
  await run("/deop carol", "MODE");
  await run("/voice carol", "MODE");
  await until(() => users().includes("+carol"));
  expect(irc.received.filter((l) => l.command === "MODE").map((l) => l.raw)).toEqual([
    "MODE #rust +oo bob carol",
    "MODE #rust -o carol",
    "MODE #rust +v carol",
  ]);
});

test("/ban uses the host from a line the nick sent, and nick!*@* before honk saw one", async () => {
  irc.op("#rust", "goose");
  await run("/ban carol", "MODE");
  irc.say("carol", "#rust", "hello");
  await until(() => texts().includes("hello"));
  await run("/ban carol", "MODE");
  await until(() => texts().includes("goose sets +b *!*@fake.host"));
  expect(irc.received.filter((l) => l.command === "MODE").map((l) => l.raw)).toEqual([
    "MODE #rust +b carol!*@*",
    "MODE #rust +b *!*@fake.host",
  ]);
});

test("/kick shows the kick Event; a nick not in the channel shows the server's error", async () => {
  irc.op("#rust", "goose");
  await run("/kick bob too loud", "KICK");
  await until(() => texts().includes("bob was kicked by goose (too loud)"));
  await until(() => !users().includes("bob"));
  await run("/kick nobody", "KICK");
  await until(() => texts().includes("nobody is not in #rust."));
});

test("/invite shows the server's 341 reply", async () => {
  irc.say("dave", "goose", "hi");
  await run("/invite dave", "INVITE");
  await until(() => texts().includes("Invited dave to #rust."));
});

test("/mode shows the 324 reply it asked for, once; one nobody asked for stays hidden", async () => {
  await run("/mode", "MODE");
  await until(() => texts().includes("Modes of #rust: +nt"));
  irc.sendRaw(":fake.irc 324 goose #rust +nt");
  irc.sendRaw(":fake.irc 324 goose #rust +ntm");
  // A line after them, so they are handled.
  irc.say("alice", "#rust", "marker");
  await until(() => texts().includes("marker"));
  expect(texts().filter((t) => t.startsWith("Modes of #rust"))).toEqual(["Modes of #rust: +nt"]);
});

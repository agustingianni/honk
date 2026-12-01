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

test("/kickban sends the ban, then the kick, and both show as Events", async () => {
  irc.op("#rust", "goose");
  const kick = irc.waitFor((l) => l.command === "KICK");
  m.handleInput("/kickban bob flooding");
  await kick;
  await until(() => texts().includes("bob was kicked by goose (flooding)"));
  expect(texts()).toContain("goose sets +b bob!*@*");
  expect(irc.received.filter((l) => l.command === "MODE" || l.command === "KICK").map((l) => l.raw)).toEqual([
    "MODE #rust +b bob!*@*",
    "KICK #rust bob flooding",
  ]);
});

test("/cycle parts and joins again with the key, and the buffer stays with its Lines", async () => {
  irc.setKey("#locked", "sekrit");
  m.handleInput("/join #locked sekrit");
  const locked = () => server().buffers["#locked"];
  const lines = () => locked()?.messages.map((x) => x.text) ?? [];
  await until(() => lines().includes("You joined #locked"));
  irc.say("alice", "#locked", "before the cycle");
  await until(() => lines().includes("before the cycle"));
  m.setActive("alpha", "#locked");
  const rejoin = irc.waitFor((l) => l.command === "JOIN");
  m.handleInput("/cycle brb");
  expect((await rejoin).raw).toBe("JOIN #locked sekrit");
  await until(() => lines().filter((t) => t === "You joined #locked").length === 2);
  expect(lines()).toContain("before the cycle");
  expect(lines()).toContain("goose left #locked (brb)");
  expect(irc.received.filter((l) => l.command === "PART").map((l) => l.raw)).toEqual(["PART #locked brb"]);
  expect(m.getSnapshot().active).toEqual({ serverId: "alpha", buffer: "#locked" });
  await until(() => (locked()?.users.length ?? 0) > 1);
  // The key stays after the cycle: a reconnect joins with it.
  irc.drop();
  await until(() => server().status === "reconnecting");
  const before = irc.received.length;
  await m.connectServer("alpha");
  await until(() => irc.received.slice(before).some((l) => l.command === "JOIN"));
  expect(irc.received.slice(before).filter((l) => l.command === "JOIN").map((l) => l.raw)).toEqual(["JOIN #locked,#rust sekrit"]);
});

test("a /cycle whose JOIN is refused leaves the buffer open and marked as left, with its key kept", async () => {
  m.handleInput("/join #locked");
  const locked = () => server().buffers["#locked"];
  await until(() => locked()?.messages.some((x) => x.text === "You joined #locked") === true);
  m.setActive("alpha", "#locked");
  // The key changes while you are in: the JOIN after the PART is refused with 475.
  irc.setKey("#locked", "newkey");
  m.handleInput("/cycle");
  await until(() => locked()?.kicked === true);
  expect(locked()!.users).toEqual([]);
  // A later /part closes it, as always.
  m.handleInput("/join #locked newkey");
  await until(() => locked()?.kicked === false);
  m.handleInput("/part");
  await until(() => locked() === undefined);
});

test("/cycle keeps the hosts honk knew, for a /ban right after it", async () => {
  irc.op("#rust", "goose");
  irc.say("carol", "#rust", "hello");
  await until(() => texts().includes("hello"));
  m.handleInput("/cycle");
  await until(() => texts().filter((t) => t === "You joined #rust").length === 2);
  irc.op("#rust", "goose");
  await until(() => users().includes("@goose"));
  await run("/ban carol", "MODE");
  expect(irc.received.filter((l) => l.command === "MODE").at(-1)!.raw).toBe("MODE #rust +b *!*@fake.host");
});

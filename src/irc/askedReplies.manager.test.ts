import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { FAST_RECONNECT, until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { findBuffer } from "./buffers.ts";

/**
 * The replies you asked for (/topic, /mode, /who, /whowas, /banlist, /umode, /setname)
 * show; the same replies, unasked, do not. A reply may name the channel or the nick in
 * another case than you typed it, and an error or a lost connection ends the ask.
 */

let irc: FakeIrcd;
let m: IrcManager;

const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
const texts = (buffer: string) => findBuffer(server(), buffer)?.messages.map((x) => x.text) ?? [];
const inChannel = (channel: string) => irc.channelList()[channel]?.some((n) => n.endsWith("goose")) === true;

/** Types `command` in `buffer`, and waits until a line that contains `last` shows there. The lines it added. */
async function shows(buffer: string, command: string, last: string): Promise<string[]> {
  m.setActive("alpha", buffer);
  const before = texts(buffer).length;
  m.handleInput(command);
  await until(() => texts(buffer).slice(before).some((t) => t.includes(last)));
  return texts(buffer).slice(before);
}

/** Sends raw lines, then a chat line in #honk, and returns what showed in `buffer` before that line. */
async function afterRaw(buffer: string, ...lines: string[]): Promise<string[]> {
  const before = texts(buffer).length;
  for (const line of lines) irc.sendRaw(line);
  irc.say("alice", "#honk", "marker");
  await until(() => texts("#honk").includes("marker"));
  return texts(buffer).slice(before).filter((t) => t !== "marker");
}

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "alpha" });
  m = new IrcManager({ protocol: FAST_RECONNECT });
  m.addServer({
    id: "alpha",
    name: "alpha",
    host: "127.0.0.1",
    port: irc.port,
    tls: false,
    nick: "goose",
    channels: ["#honk", "#rust"],
    autoConnect: false,
  });
  await m.connectServer("alpha");
  await until(() => inChannel("#honk") && inChannel("#rust") && Boolean(findBuffer(server(), "#rust")));
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

/**
 * Joins #Mixed, a channel whose name the server keeps with a capital M. Waits for the
 * join's topic line too, so it can't land among the lines of a test's next command.
 */
async function inMixed(): Promise<void> {
  irc.setTopic("#Mixed", "mixed case", "alice");
  m.handleInput("/join #Mixed");
  await until(() => inChannel("#Mixed") && texts("#Mixed").includes("Topic: mixed case"));
}

test("/topic #mixed shows the topic of #Mixed and who set it", async () => {
  await inMixed();
  const lines = await shows("#Mixed", "/topic #mixed", "alice");
  expect(lines.join("\n")).toContain("mixed case");
});

test("/banlist in #Mixed shows its list, which the server names #Mixed", async () => {
  await inMixed();
  m.setActive("alpha", "#Mixed");
  // As soju keeps it: the buffer's name is the one you typed, the server's the one it made.
  expect(await shows("#Mixed", "/banlist", "No bans")).toEqual(["No bans on #Mixed."]);
});

test("/mode #HONK shows the modes of #honk, and when it was made", async () => {
  m.setActive("alpha", "#honk");
  const before = texts("#honk").length;
  m.handleInput("/mode #HONK");
  // As a server that names the channel as it made it: before fakeircd's own 324.
  irc.sendRaw(":fake.server 324 $NICK #Honk +nt");
  irc.sendRaw(":fake.server 329 $NICK #Honk 1764338580");
  await until(() => texts("#honk").length >= before + 2);
  const lines = texts("#honk").slice(before);
  expect(lines.some((t) => t.includes("+nt"))).toBe(true);
  expect(lines.some((t) => /2025/.test(t))).toBe(true);
});

test("/names #HONK shows the names in #honk", async () => {
  const lines = await shows("#honk", "/names #HONK", "goose");
  expect(lines.some((t) => t.startsWith("#honk (") && t.includes("goose"))).toBe(true);
});

test("/who #HONK shows the people of #honk", async () => {
  const lines = await shows("#honk", "/who #HONK", "goose");
  expect(lines.length).toBeGreaterThan(0);
});

test("/whowas BOB shows when Bob was here", async () => {
  irc.join("Bob", "#honk");
  irc.quit("Bob");
  const lines = await shows("#honk", "/whowas BOB", "Bob was");
  expect(lines.join("\n")).toContain("Bob was ~bob@fake.host (Bob the fake user) on fake.irc");
});

test("/umode after /nick Goose shows your modes where you are", async () => {
  m.handleInput("/nick Goose");
  await until(() => server().nick === "Goose");
  const lines = await shows("#honk", "/umode", "mode");
  expect(lines.length).toBeGreaterThan(0);
});

test("/setname with the real name you have still says it", async () => {
  await shows("#honk", "/setname Mother Goose", "Mother Goose");
  const lines = await shows("#honk", "/setname Mother Goose", "Mother Goose");
  expect(lines).toEqual(["Your real name is now Mother Goose."]);
});

test("a /topic answered with no topic does not take the 333 after it", async () => {
  await shows("#rust", "/topic", "No topic is set");
  const lines = await afterRaw("#rust", ":fake.server 333 $NICK #rust mallory 1764338580");
  expect(lines.join("\n")).not.toContain("mallory");
});

test("a /banlist of a channel that does not exist ends with its error: a later list does not show", async () => {
  await shows("#honk", "/mode #NOPE +b", "#NOPE");
  const lines = await afterRaw("#honk", ":fake.server 368 $NICK #nope :End of channel ban list");
  expect(lines).toEqual([]);
});

test("a knock in the middle of a /banlist does not end it", async () => {
  m.setActive("alpha", "#honk");
  const before = texts("#honk").length;
  m.handleInput("/banlist");
  // Before fakeircd's answer: someone knocks on #honk.
  irc.sendRaw(":fake.server 710 $NICK #honk mallory!m@h :has asked for an invite");
  await until(() => texts("#honk").slice(before).some((t) => t.startsWith("No bans")));
});

test("an ask cut off by a lost connection is forgotten: the reply after the reconnect does not show", async () => {
  m.setActive("alpha", "#honk");
  m.handleInput("/mode #honk +b");
  const before = texts("#honk").length;
  irc.drop();
  await until(() => server().status !== "connected");
  // honk's own rejoin line, so it can't land among the lines after the 368.
  await until(() => server().status === "connected" && texts("#honk").slice(before).includes("You joined #honk"));
  const lines = await afterRaw("#honk", ":fake.server 368 $NICK #honk :End of channel ban list");
  expect(lines).toEqual([]);
});

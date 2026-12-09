import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { findBuffer } from "./buffers.ts";

/** /banlist against fakeircd (#372): the lists of a channel, and the replies nobody asked for. */

let irc: FakeIrcd;
let m: IrcManager;

const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
const texts = () => findBuffer(server(), "#rust")?.messages.map((x) => x.text) ?? [];

/** Starts fakeircd with `chanmodes` in its 005 (null: none, the RFC's "beI"), and joins #rust. */
async function start(chanmodes: string | null = null): Promise<void> {
  irc = await FakeIrcd.start({ network: "alpha" });
  irc.chanmodes = chanmodes;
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
  await until(() => findBuffer(server(), "#rust")?.users.some((u) => u.nick === "goose") ?? false);
  m.setActive("alpha", "#rust");
}

beforeEach(async () => {
  await start();
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

/** Types `command`, and waits until a line that starts with `last` shows. The lines it added. */
async function shows(command: string, last: string): Promise<string[]> {
  const before = texts().length;
  m.handleInput(command);
  await until(() => texts().slice(before).some((t) => t.startsWith(last)));
  return texts().slice(before);
}

/** Sends recorded replies, then a chat line, and returns what showed before that line. */
async function afterRaw(...lines: string[]): Promise<string[]> {
  const before = texts().length;
  for (const line of lines) irc.sendRaw(line);
  irc.say("alice", "#rust", "marker");
  await until(() => texts().includes("marker"));
  return texts().slice(before, -1);
}

test("/banlist shows each ban with who set it and when, once the list ends", async () => {
  irc.op("#rust", "goose");
  m.handleInput("/ban *!*@bad.host");
  m.handleInput("/ban troll!*@*");
  await until(() => texts().includes("goose sets +b troll!*@*"));
  const lines = await shows("/banlist", "Remove one");
  expect(lines[0]).toBe("Bans on #rust:");
  expect(lines[1]).toMatch(/^\*!\*@bad\.host, set by goose on \d{4}-\d\d-\d\d \d\d:\d\d$/);
  expect(lines[2]).toStartWith("troll!*@*, set by goose on ");
  expect(lines[3]).toBe("Remove one with /unban <mask>.");
  expect(lines).toHaveLength(4);
});

test("an empty list says so", async () => {
  expect(await shows("/banlist", "No bans")).toEqual(["No bans on #rust."]);
});

test("/banlist e and /banlist I show the exception lists", async () => {
  // fakeircd shows these lists to ops only.
  irc.op("#rust", "goose");
  await until(() => texts().includes("ChanServ sets +o goose"));
  m.handleInput("/mode +e *!*@friend.host");
  m.handleInput("/mode +I *!*@invited.host");
  await until(() => texts().includes("goose sets +I *!*@invited.host"));
  const excepts = await shows("/banlist e", "Remove one");
  expect(excepts[0]).toBe("Ban exceptions on #rust:");
  expect(excepts[1]).toStartWith("*!*@friend.host, set by goose on ");
  expect(excepts[2]).toBe("Remove one with /mode -e <mask>.");
  const invex = await shows("/banlist I", "Remove one");
  expect(invex[0]).toBe("Invite exceptions on #rust:");
  expect(invex[1]).toStartWith("*!*@invited.host, set by goose on ");
  expect(invex[2]).toBe("Remove one with /mode -I <mask>.");
});

test("/banlist q shows the quiets where CHANMODES has q, as on Solanum", async () => {
  m.disconnectAll();
  await irc.stop();
  await start("eIbq,k,flj,mnt");
  irc.op("#rust", "goose");
  m.handleInput("/mode +q spammer!*@*");
  await until(() => texts().includes("goose sets +q spammer!*@*"));
  const lines = await shows("/banlist q", "Remove one");
  expect(lines[0]).toBe("Quiets on #rust:");
  expect(lines[1]).toStartWith("spammer!*@*, set by goose on ");
  expect(lines[2]).toBe("Remove one with /mode -q <mask>.");
});

test("/banlist q on a server without quiets says so, and sends nothing", async () => {
  const before = irc.received.length;
  expect(await shows("/banlist q", "alpha has no")).toEqual(["alpha has no list of quiets."]);
  expect(irc.received.slice(before).filter((l) => l.command === "MODE")).toEqual([]);
});

test("an error such as 482 ends the ask and shows the error, and a later list shows nothing", async () => {
  // fakeircd shows the exception list to ops only, as hybrid does.
  const lines = await shows("/banlist e", "You must be");
  expect(lines).toEqual(["You must be a channel operator in #rust to do that."]);
  expect(
    await afterRaw(":fake.irc 348 goose #rust *!*@late.host alice 1764590000", ":fake.irc 349 goose #rust :End of channel exception list"),
  ).toEqual([]);
});

test("a list nobody asked for shows nothing", async () => {
  expect(
    await afterRaw(
      ":fake.irc 367 goose #rust *!*@bad.host alice 1764590000",
      ":fake.irc 368 goose #rust :End of channel ban list",
      ":fake.irc 729 goose #rust q :End of channel quiet list",
    ),
  ).toEqual([]);
});

test("/mode b asks for the bans too, so its list reads the same", async () => {
  expect(await shows("/mode b", "No bans")).toEqual(["No bans on #rust."]);
});

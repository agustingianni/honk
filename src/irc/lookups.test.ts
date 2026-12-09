import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { findBuffer } from "./buffers.ts";

// /who, /whowas and /names (#365): each reply shows as one block where you typed the
// command, once its end numeric comes. A reply nobody asked for shows nothing.

let irc: FakeIrcd;
let m: IrcManager;

const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
const texts = (buffer: string) => findBuffer(server(), buffer)?.messages.map((x) => x.text) ?? [];
const allTexts = () => Object.keys(server().buffers).flatMap(texts);
const users = (buffer: string) => findBuffer(server(), buffer)?.users?.map((u) => u.prefix + u.nick) ?? [];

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
    channels: ["#honk"],
    autoConnect: false,
  });
  await m.connectServer("alpha");
  await until(() => users("#honk").includes("carol"));
  // honk sends a WHO of its own after the join. Its reply may answer a /who typed while
  // it is on the way, with rows from before the test changed anything: wait for it.
  await until(() => irc.received.some((l) => l.command === "WHO" && l.params[0] === "#honk"));
  await settle();
  m.setActive("alpha", "#honk");
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

let settles = 0;
/**
 * Waits for a line the server sends now, so every line it sent before has arrived. Each
 * call sends its own text: a text from an earlier call is already on screen.
 */
async function settle(): Promise<void> {
  const text = `settled ${++settles}`;
  irc.say("alice", "#honk", text);
  await until(() => texts("#honk").includes(text));
}

test("/who lists the people of the channel you are in, with who is away", async () => {
  irc.setAway("bob", "lunch");
  m.handleInput("/who");
  await until(() => texts("#honk").some((t) => t.startsWith("#honk: ")));
  const at = texts("#honk").findIndex((t) => t.startsWith("#honk: "));
  expect(texts("#honk").slice(at)).toEqual([
    "#honk: 4 people",
    "@alice is ~alice@fake.host (alice the fake user)",
    "+bob is ~bob@fake.host (bob the fake user), away",
    "carol is ~carol@fake.host (carol the fake user)",
    "goose is ~goose@fake.host (goose the client)",
  ]);
  expect(irc.received.some((l) => l.command === "WHO" && l.params[0] === "#honk")).toBe(true);
});

test("/who of a mask that matches nobody says so", async () => {
  m.handleInput("/who nobody*");
  await until(() => texts("#honk").includes("No one matches nobody*."));
});

test("a WHO reply nobody asked for shows nothing", async () => {
  irc.sendRaw(":fake.irc 352 goose #honk ~alice fake.host fake.irc alice H@ :0 alice");
  irc.sendRaw(":fake.irc 315 goose #honk :End of /WHO list.");
  await settle();
  expect(allTexts().some((t) => t.includes("alice") && t.includes("fake.host"))).toBe(false);
  expect(allTexts().some((t) => t.includes("End of /WHO"))).toBe(false);
});

test("/raw WHO shows its reply as /who does", async () => {
  m.handleInput("/raw WHO carol");
  await until(() => texts("#honk").includes("carol: 1 person"));
  expect(texts("#honk").at(-1)).toBe("carol is ~carol@fake.host (carol the fake user)");
});

test("/whowas says who the nick was and when they left", async () => {
  irc.quit("carol");
  await until(() => !users("#honk").includes("carol"));
  m.handleInput("/whowas carol");
  await until(() => texts("#honk").some((t) => t.startsWith("carol was ")));
  expect(texts("#honk").at(-1)).toMatch(/^carol was ~carol@fake\.host \(carol the fake user\) on fake\.irc \(\d{4}-\d{2}-\d{2} \d{2}:\d{2}\)$/);
});

test("/whowas of a nick the server has no record of shows the server error once", async () => {
  m.handleInput("/whowas nobody");
  await until(() => irc.received.some((l) => l.command === "WHOWAS"));
  await settle();
  expect(texts("#honk").filter((t) => t.includes("nobody"))).toEqual(["The server has no record of nobody."]);
});

test("/names shows the nicks of this channel, as the user list orders them", async () => {
  m.handleInput("/names");
  await until(() => texts("#honk").some((t) => t.startsWith("#honk (")));
  expect(texts("#honk").at(-1)).toBe("#honk (4): @alice +bob carol goose");
});

test("/who and /names of an open channel typed in *status show in that channel", async () => {
  m.setActive("alpha", STATUS_BUFFER);
  m.handleInput("/names #honk");
  m.handleInput("/who #honk");
  await until(() => texts("#honk").includes("#honk: 4 people"));
  expect(texts("#honk")).toContain("#honk (4): @alice +bob carol goose");
  expect(texts(STATUS_BUFFER).some((t) => t.startsWith("#honk"))).toBe(false);
});

test("/names of a channel you are not in shows it without opening it", async () => {
  irc.setUsers("#elsewhere", ["@dave", "erin"]);
  m.handleInput("/names #elsewhere");
  await until(() => texts("#honk").some((t) => t.startsWith("#elsewhere")));
  expect(texts("#honk").at(-1)).toBe("#elsewhere (2): @dave erin");
  expect(findBuffer(server(), "#elsewhere")).toBeUndefined();
});

test("/names of a channel that does not exist says the server shows no one", async () => {
  m.handleInput("/names #nope");
  await until(() => texts("#honk").includes("The server shows no one in #nope."));
});

test("a NAMES reply nobody asked for only fills the user list, as on join", async () => {
  irc.sendRaw(":fake.irc 353 goose = #honk :@alice +bob carol goose dave");
  irc.sendRaw(":fake.irc 366 goose #honk :End of /NAMES list.");
  await until(() => users("#honk").includes("dave"));
  await settle();
  expect(allTexts().some((t) => t.includes("dave"))).toBe(false);
});

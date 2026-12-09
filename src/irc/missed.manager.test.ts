import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { FAST_RECONNECT, until } from "../../dev/fakeircd/testing.ts";
import type { MentionEvent } from "../notify.ts";
import { IrcManager } from "./manager.ts";
import { findBuffer } from "./buffers.ts";

/**
 * The lines you missed while the connection was down: after the reconnect, the History
 * brings them back unread, a line for you is a mention, and the missed mentions are
 * reported once, as one batch (see missed.ts).
 */

let irc: FakeIrcd;
let m: IrcManager;
/** Each report of missed mentions, as the texts of its lines. */
let reports: string[][];

const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
const buffer = (name: string) => findBuffer(server(), name);
const line = (name: string, text: string) => buffer(name)?.messages.find((x) => x.text === text);
const inChannel = (channel: string) => irc.channelList()[channel]?.some((n) => /goose/.test(n)) === true;

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "alpha" });
  m = new IrcManager({ protocol: FAST_RECONNECT });
  // Its own list: a report of the last test's manager may still come.
  const mine: string[][] = [];
  reports = mine;
  m.onMissedMentions((events: MentionEvent[]) => mine.push(events.map((e) => e.text)));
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
  await until(() => inChannel("#honk") && inChannel("#rust") && Boolean(buffer("#rust")));
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

/** Drops the link, runs `whileAway` while honk is offline, and waits until `last` is back in `name`. */
async function away(whileAway: () => void, name: string, last: string): Promise<void> {
  irc.drop();
  await until(() => server().status !== "connected");
  whileAway();
  await until(() => server().status === "connected" && Boolean(line(name, last)), 5000);
}

test("the mentions you missed are reported once, as one batch, after the History", async () => {
  await away(
    () => {
      irc.say("alice", "#honk", "goose: are you there?");
      irc.say("bob", "#rust", "goose: and here?");
    },
    "#rust",
    "goose: and here?",
  );
  expect(line("#honk", "goose: are you there?")?.isMention).toBe(true);
  await until(() => reports.length > 0, 6000);
  // Both lines came in their own History batch: one report still holds both.
  await Bun.sleep(100);
  expect(reports).toEqual([["goose: are you there?", "goose: and here?"]]);
});

test("a second drop reports only what you missed since the first", async () => {
  await away(() => irc.say("alice", "#honk", "goose: one"), "#honk", "goose: one");
  await until(() => reports.length === 1, 6000);
  await away(() => irc.say("alice", "#honk", "goose: two"), "#honk", "goose: two");
  await until(() => reports.length === 2, 6000);
  expect(reports[1]).toEqual(["goose: two"]);
}, 15_000);

test("a missed line that names the nick you had is a mention while you are back as another", async () => {
  // The dead connection still holds "goose": honk comes back as another nick.
  irc.holdNick("goose");
  await away(() => irc.say("alice", "#honk", "goose: you there?"), "#honk", "goose: you there?");
  expect(server().nick).not.toBe("goose");
  expect(line("#honk", "goose: you there?")?.isMention).toBe(true);
  await until(() => reports.length === 1, 6000);
  expect(reports[0]).toEqual(["goose: you there?"]);
});

test("a channel you join after the reconnect has no missed lines: its History is no mention", async () => {
  irc.join("alice", "#later");
  await away(
    () => {
      irc.say("alice", "#later", "goose: before you came");
      irc.say("alice", "#honk", "nothing for you");
    },
    "#honk",
    "nothing for you",
  );
  m.handleInput("/join #later");
  await until(() => Boolean(line("#later", "goose: before you came")));
  expect(line("#later", "goose: before you came")?.isMention).not.toBe(true);
  await Bun.sleep(3_500);
  expect(reports).toEqual([]);
});

test("a server closed before the report comes reports nothing", async () => {
  await away(() => irc.say("alice", "#honk", "goose: are you there?"), "#honk", "goose: are you there?");
  m.closeServer("alpha", true);
  await Bun.sleep(3_500);
  expect(reports).toEqual([]);
});

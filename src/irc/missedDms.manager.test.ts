import { afterEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import type { MentionEvent } from "../notify.ts";
import { IrcManager } from "./manager.ts";
import type { Casemapping } from "./protocol/casemapping.ts";

/**
 * The DMs you missed through the IrcManager: honk asks each one once, whatever case the
 * server names it in, and reports its line as a missed mention in the open DM it goes to.
 */

let irc: FakeIrcd;
let m: IrcManager;
/** Each report of missed mentions, as the texts of its lines. */
let reports: string[][];

const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
const texts = (buffer: string) => server().buffers[buffer]?.messages.map((x) => x.text) ?? [];
/** The DMs whose latest History honk asked for. */
const latestAsked = () =>
  irc.received.filter((l) => l.command === "CHATHISTORY" && l.params[0] === "LATEST" && !l.params[1]?.startsWith("#")).map((l) => l.params[1]);

async function connect(casemapping?: Casemapping): Promise<void> {
  irc = await FakeIrcd.start({ network: "alpha", casemapping });
  m = new IrcManager();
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
    channels: ["#honk"],
    autoConnect: false,
  });
  await m.connectServer("alpha");
  await until(() => Boolean(server().buffers["#honk"]));
  m.setActive("alpha", "#honk");
}

/** Loses the connection, lets `away` happen on the server, and reconnects. */
async function dropAndReconnect(away: () => void): Promise<void> {
  irc.drop();
  await until(() => server().status === "reconnecting");
  away();
  await m.connectServer("alpha");
  await until(() => server().status === "connected");
}

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

test("a DM open as BOB that Bob wrote to while you were away is asked once, and reports its line", async () => {
  await connect();
  m.handleInput("/query BOB");
  await until(() => Boolean(server().buffers["BOB"]));
  m.setActive("alpha", "#honk");
  // The server names him Bob: the DM open as BOB is the same one.
  await dropAndReconnect(() => irc.say("Bob", "goose", "are you there?"));
  await until(() => texts("BOB").includes("are you there?"));
  expect(latestAsked()).toEqual(["Bob"]);
  // A missed line in a DM is a missed mention, reported once a few seconds later.
  await until(() => reports.length === 1, 5000);
  expect(reports).toEqual([["are you there?"]]);
});

test("with CASEMAPPING=ascii, dan[ and the open DM dan{ are two people, and each is asked", async () => {
  await connect("ascii");
  m.handleInput("/query dan{");
  await until(() => Boolean(server().buffers["dan{"]));
  m.setActive("alpha", "#honk");
  await dropAndReconnect(() => irc.say("dan[", "goose", "hi"));
  await until(() => latestAsked().length === 2);
  expect(latestAsked().sort()).toEqual(["dan[", "dan{"]);
});

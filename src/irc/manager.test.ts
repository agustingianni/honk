import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import type { MentionEvent } from "../notify.ts";
import { IrcManager } from "./manager.ts";
import { timestampParam } from "./protocol/message.ts";
import { MISSED_TARGETS_PAGES } from "./missed.ts";
import { STATUS_BUFFER } from "./names.ts";
import { findBuffer } from "./buffers.ts";
import { at } from "../testFixtures.ts";

let irc: FakeIrcd;
let m: IrcManager;

const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
const texts = (buffer: string) => findBuffer(server(), buffer)?.messages.map((x) => x.text) ?? [];
const allTexts = () => Object.keys(server().buffers).flatMap(texts);
const invited = () => allTexts().some((t) => t.includes(" invited "));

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
  await until(() => Boolean(findBuffer(server(), "#honk")));
  m.setActive("alpha", "#honk");
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

test("an invite for you says you were invited", async () => {
  irc.sendRaw(":alice!a@h INVITE $NICK #secret");
  await until(invited);
  expect(texts("#honk")).toContain("alice invited you to #secret. Type /join #secret to accept.");
});

test("an invite for you offers to join, and honk does not join on its own", async () => {
  irc.sendRaw(":alice!a@h INVITE $NICK #secret");
  await until(invited);
  expect(server().invites).toEqual([{ channel: "#secret", by: "alice" }]);
  // The invite line's names are clickable: a click on #secret joins it.
  expect(findBuffer(server(), "#honk")!.messages.at(-1)!.clickableNames).toBe(true);
  expect(irc.received.filter((l) => l.command === "JOIN").map((l) => l.params[0])).toEqual(["#honk"]);
});

test("a second invite to the same channel replaces the first, and the newest comes first", async () => {
  irc.sendRaw(":alice!a@h INVITE $NICK #secret");
  irc.sendRaw(":bob!b@h INVITE $NICK #other");
  irc.sendRaw(":carol!c@h INVITE $NICK #SECRET");
  await until(() => server().invites?.length === 2 && server().invites?.[0]?.by === "carol");
  expect(server().invites).toEqual([
    { channel: "#SECRET", by: "carol" },
    { channel: "#other", by: "bob" },
  ]);
});

test("joining the channel you were invited to ends the invite", async () => {
  irc.sendRaw(":alice!a@h INVITE $NICK #secret");
  await until(() => server().invites?.length === 1);
  m.handleInput("/join #secret");
  await until(() => Boolean(findBuffer(server(), "#secret")));
  expect(server().invites ?? []).toEqual([]);
});

test("an invite to a channel you are in offers no join, so a later /part does not bring it back", async () => {
  irc.sendRaw(":alice!a@h INVITE $NICK #honk");
  await until(invited);
  expect(server().invites ?? []).toEqual([]);
});

test("a click on a channel you were kicked from joins it, as after a new invite", async () => {
  irc.sendRaw(":alice!a@h KICK #honk $NICK :out");
  await until(() => findBuffer(server(), "#honk")?.kicked === true);
  const join = irc.waitFor((l) => l.command === "JOIN" && l.params[0] === "#honk");
  m.openChannel("alpha", "#honk");
  await join;
});

test("an old invite, such as one a bouncer plays back, shows but offers no join", async () => {
  irc.sendRaw("@time=2020-01-01T00:00:00.000Z :alice!a@h INVITE $NICK #secret");
  await until(invited);
  expect(server().invites ?? []).toEqual([]);
});

test("an invite ends with the connection", async () => {
  irc.sendRaw(":alice!a@h INVITE $NICK #secret");
  await until(() => server().invites?.length === 1);
  m.disconnectServer("alpha");
  await until(() => server().status === "disconnected");
  expect(server().invites ?? []).toEqual([]);
});

test("/disconnect says so in *status", async () => {
  m.disconnectServer("alpha");
  await until(() => server().status === "disconnected");
  expect(texts(STATUS_BUFFER).at(-1)).toBe("Disconnected.");
});

test("an invite for you matches your nick in any case", async () => {
  irc.sendRaw(":alice!a@h INVITE GOOSE #secret");
  await until(invited);
  expect(texts("#honk")).toContain("alice invited you to #secret. Type /join #secret to accept.");
});

test("an invite for someone else names them, in that channel", async () => {
  m.setActive("alpha", STATUS_BUFFER);
  irc.sendRaw(":alice!a@h INVITE bob #honk");
  await until(invited);
  expect(texts("#honk")).toContain("alice invited bob to #honk");
  expect(allTexts().some((t) => t.includes("invited you"))).toBe(false);
});

test("an invite for someone else to a channel you are not in goes to *status, not the open DM", async () => {
  m.handleInput("/query carol");
  await until(() => m.getSnapshot().active?.buffer === "carol");
  irc.sendRaw(":alice!a@h INVITE bob #other");
  await until(invited);
  expect(texts(STATUS_BUFFER)).toContain("alice invited bob to #other");
  expect(texts("carol")).toEqual([]);
  expect(findBuffer(server(), "#other")).toBeUndefined();
});

test("an invite whose channel is the name of a DM does not go into that DM", async () => {
  m.handleInput("/query dave");
  await until(() => Boolean(findBuffer(server(), "dave")));
  m.setActive("alpha", "#honk");
  irc.sendRaw(":alice!a@h INVITE bob dave");
  await until(invited);
  expect(texts("dave")).toEqual([]);
  expect(texts(STATUS_BUFFER)).toContain("alice invited bob to dave");
});

test("an invite for your new nick after /nick says you were invited", async () => {
  m.handleInput("/nick gander");
  await until(() => server().nick === "gander");
  irc.sendRaw(":alice!a@h INVITE gander #secret");
  await until(invited);
  expect(texts("#honk")).toContain("alice invited you to #secret. Type /join #secret to accept.");
});

const said = (buffer: string) =>
  findBuffer(server(), buffer)?.messages.filter((x) => x.kind !== "join" && x.kind !== "system") ?? [];

test("a NICK onto the nick of an open DM merges the two, and the screen follows", async () => {
  irc.sendRaw(":robert!r@h PRIVMSG $NICK :hi from robert");
  irc.sendRaw(":bob!b@h PRIVMSG $NICK :hi from bob");
  await until(() => texts("bob").includes("hi from bob") && texts("robert").includes("hi from robert"));
  m.setActive("alpha", "bob");
  irc.sendRaw(":bob!b@h NICK robert");
  await until(() => !findBuffer(server(), "bob"));
  expect(m.getSnapshot().active).toEqual(at("alpha", "robert"));
});

test("a draft/multiline message shows as one Line with the BATCH msgid", async () => {
  irc.sendRaw("@msgid=ml1 :alice!a@h BATCH +m draft/multiline #honk");
  irc.sendRaw("@batch=m :alice!a@h PRIVMSG #honk :one");
  irc.sendRaw("@batch=m :alice!a@h PRIVMSG #honk :two");
  irc.sendRaw(":fake.irc BATCH -m");
  irc.sendRaw(":bob!b@h PRIVMSG #honk :after");
  await until(() => texts("#honk").includes("after"));
  expect(said("#honk").map((x) => [x.kind, x.from, x.text, x.msgid])).toEqual([
    ["message", "alice", "one\ntwo", "ml1"],
    ["message", "bob", "after", undefined],
  ]);
});

test("a draft/multiline notice to a channel shows as one notice", async () => {
  irc.sendRaw(":alice!a@h BATCH +m draft/multiline #honk");
  irc.sendRaw("@batch=m :alice!a@h NOTICE #honk :one");
  irc.sendRaw("@batch=m;draft/multiline-concat :alice!a@h NOTICE #honk :two");
  irc.sendRaw(":fake.irc BATCH -m");
  await until(() => said("#honk").length > 0);
  expect(said("#honk").map((x) => [x.kind, x.text])).toEqual([["notice", "onetwo"]]);
});

test("a live REDACT shows the Line as deleted, in its place and with its time, also without a Log", async () => {
  irc.sendRaw("@time=2026-11-01T10:00:00.000Z;msgid=m42 :alice!a@h PRIVMSG #honk :my password is hunter2");
  irc.sendRaw("@time=2026-11-01T10:00:01.000Z :bob!b@h PRIVMSG #honk :after");
  await until(() => texts("#honk").includes("after"));
  irc.sendRaw(":alice!a@h REDACT #honk m42 :oops");
  await until(() => !texts("#honk").includes("my password is hunter2"));
  expect(said("#honk").map((x) => [x.kind, x.from, x.text, x.msgid, new Date(x.timestamp).toISOString()])).toEqual([
    ["message", "alice", "[message deleted by alice]", "m42", "2026-11-01T10:00:00.000Z"],
    ["message", "bob", "after", undefined, "2026-11-01T10:00:01.000Z"],
  ]);
  const asked = irc.received.filter((l) => l.command === "CAP" && l.params[0] === "REQ").flatMap((l) => l.params.at(-1)!.split(" "));
  expect(asked).toContain("draft/message-redaction");
});

test("a REDACT that targets your nick deletes the Line in the sender's DM", async () => {
  irc.sendRaw("@msgid=d1 :alice!a@h PRIVMSG goose :psst, my pin is 1234");
  await until(() => texts("alice").length > 0);
  irc.sendRaw(":alice!a@h REDACT goose d1");
  await until(() => texts("alice").includes("[message deleted by alice]"));
  expect(texts("alice")).toEqual(["[message deleted by alice]"]);
});

test("a REDACT for a msgid honk does not have changes nothing", async () => {
  irc.sendRaw("@msgid=x7 :alice!a@h PRIVMSG #honk :hello");
  await until(() => texts("#honk").includes("hello"));
  const before = findBuffer(server(), "#honk");
  irc.sendRaw(":alice!a@h REDACT #honk nope");
  irc.sendRaw(":bob!b@h PRIVMSG #honk :after");
  await until(() => texts("#honk").includes("after"));
  expect(said("#honk").map((x) => x.text)).toEqual(["hello", "after"]);
  expect(before?.messages[0]).toBe(findBuffer(server(), "#honk")!.messages[0]);
});

test("a REDACT in a DM from someone else, such as an operator, still deletes the Line", async () => {
  irc.sendRaw("@msgid=d9 :alice!a@h PRIVMSG goose :buy cheap pills");
  await until(() => texts("alice").length > 0);
  irc.sendRaw(":oper!o@h REDACT goose d9 :spam");
  await until(() => texts("alice").includes("[message deleted by oper]"));
  expect(texts("alice")).toEqual(["[message deleted by oper]"]);
});

/** CHATHISTORY TARGETS requests honk sent for the DMs you missed (not the backfill's). */
const targetsAsked = () => irc.received.filter((l) => l.command === "CHATHISTORY" && l.params[0] === "TARGETS");

/**
 * Gives each server time its own millisecond, so TARGETS pages can move on. Returns the
 * times given out, in order.
 */
function steppedClock(): number[] {
  const times: number[] = [];
  irc.now = () => {
    times.push(Math.max(Date.now(), (times.at(-1) ?? 0) + 1));
    return times.at(-1)!;
  };
  return times;
}

/** Alice says a line in each of `count` channels. Then waits until honk's clock is past the server's again. */
async function busyChannels(count: number): Promise<void> {
  const times = steppedClock();
  for (let i = 1; i <= count; i++) irc.say("alice", `#c${i}`, `busy ${i}`);
  await until(() => Date.now() > times.at(-1)!);
}

/** Loses the connection, lets `away` happen on the server, and reconnects. */
async function dropAndReconnect(away: () => void): Promise<void> {
  irc.drop();
  await until(() => server().status === "reconnecting");
  away();
  await m.connectServer("alpha");
  await until(() => server().status === "connected");
}

test("a DM you missed is loaded with its badge when more than one TARGETS page of channels was active", async () => {
  await busyChannels(60);
  await dropAndReconnect(() => irc.say("bob", "goose", "are you there?"));
  await until(() => texts("bob").includes("are you there?"));
  expect(findBuffer(server(), "bob")!.unread).toBe(1);
  expect(targetsAsked().length).toBeGreaterThan(1);
});

test("with fewer targets than one page holds, honk sends one TARGETS", async () => {
  await busyChannels(10);
  await dropAndReconnect(() => irc.say("bob", "goose", "are you there?"));
  await until(() => texts("bob").includes("are you there?"));
  // bob loads after the last page: no TARGETS can follow.
  expect(targetsAsked().length).toBe(1);
});

test("TARGETS pages follow the server's page cap, and stop after MISSED_TARGETS_PAGES", async () => {
  irc.chathistoryLimit = 2;
  await busyChannels(60);
  await dropAndReconnect(() => {});
  await until(() => targetsAsked().length >= MISSED_TARGETS_PAGES);
  await irc.synced();
  expect(targetsAsked().map((l) => l.params[3])).toEqual(Array.from({ length: MISSED_TARGETS_PAGES }, () => "2"));
});

test("when a later TARGETS page fails, the DMs of the earlier pages still load", async () => {
  irc.chathistoryLimit = 2;
  // The JOIN of honk's rejoin falls inside the TARGETS range or not, by a millisecond
  // on a slow runner, and that moves the pages: leave #honk out of TARGETS.
  irc.hiddenTargets.add("#honk");
  await dropAndReconnect(() => {
    const times = steppedClock();
    irc.say("bob", "goose", "are you there?");
    irc.say("alice", "#c1", "busy");
    irc.say("alice", "#c2", "busy");
    // Page 1 names bob and #c1; page 2 starts at the time of #c1, and fails.
    irc.failHistoryIn.add(timestampParam(times[1]!).toLowerCase());
  });
  await until(() => texts("bob").includes("are you there?"));
  expect(targetsAsked().length).toBe(2);
});

/** The DMs whose latest History honk asked for. */
const latestAsked = () =>
  irc.received.filter((l) => l.command === "CHATHISTORY" && l.params[0] === "LATEST" && !l.params[1]?.startsWith("#")).map((l) => l.params[1]);

test("without draft/chathistory, honk asks no TARGETS after a reconnect", async () => {
  irc.withheldCaps.add("draft/chathistory");
  await dropAndReconnect(() => irc.say("bob", "goose", "are you there?"));
  // A line through the rejoined #honk: the login is over, and so is the time to ask.
  irc.say("alice", "#honk", "after");
  await until(() => texts("#honk").includes("after"));
  expect(targetsAsked()).toEqual([]);
});

test("a TARGETS reply that honk did not ask for loads no DM", async () => {
  await dropAndReconnect(() => irc.say("bob", "goose", "are you there?"));
  await until(() => texts("bob").includes("are you there?"));
  expect(latestAsked()).toEqual(["bob"]);
  const at = timestampParam(Date.now());
  irc.sendRaw(":fake.irc BATCH +t1 draft/chathistory-targets");
  irc.sendRaw(`@batch=t1 :fake.irc CHATHISTORY TARGETS carol ${at}`);
  irc.sendRaw(":fake.irc BATCH -t1");
  irc.say("alice", "#honk", "after");
  await until(() => texts("#honk").includes("after"));
  await irc.synced();
  expect(latestAsked()).toEqual(["bob"]);
});

test("a DM open as BOB that Bob wrote to while you were away is asked once, and reports its line", async () => {
  const reports: string[][] = [];
  m.onMissedMentions((events: MentionEvent[]) => reports.push(events.map((e) => e.text)));
  m.handleInput("/query BOB");
  await until(() => Boolean(findBuffer(server(), "BOB")));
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
  // The next connection gets ascii in its 005.
  irc.casemapping = "ascii";
  m.handleInput("/query dan{");
  await until(() => Boolean(findBuffer(server(), "dan{")));
  m.setActive("alpha", "#honk");
  await dropAndReconnect(() => irc.say("dan[", "goose", "hi"));
  await until(() => latestAsked().length === 2);
  expect(latestAsked().sort()).toEqual(["dan[", "dan{"]);
});

test("after the computer sleeps, a connected server reconnects", async () => {
  const first = irc.received.find((l) => l.command === "JOIN")!.client;
  // As if the wake check last ran 20 s ago: its next run, within 5 s, sees the jump.
  (m as unknown as { lastWakeTick: number }).lastWakeTick -= 20_000;
  await irc.waitFor((l) => l.command === "JOIN" && l.client !== first, 10_000);
  irc.sendRaw(":bob!b@h PRIVMSG #honk :done");
  await until(() => texts("#honk").includes("done"));
  expect(texts(STATUS_BUFFER)).toContain("The computer woke from sleep. Reconnecting...");
}, 15_000);

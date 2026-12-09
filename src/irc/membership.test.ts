import { describe, expect, test } from "bun:test";
import { buffer as testBuffer, bufferNames, server as testServer } from "../testFixtures.ts";
import { addBuffer, bufferKey, createBuffer, findBuffer, mergeBuffers, removeBuffer, renameBuffer } from "./buffers.ts";
import { eventOf } from "./logRecorder.ts";
import { Membership, type MembershipHost } from "./membership.ts";
import { STATUS_BUFFER } from "./names.ts";
import { nameKey } from "./protocol/casemapping.ts";
import { DEFAULT_CHANTYPES } from "./protocol/isupport.ts";
import { UserLists } from "./userList.ts";
import type { LineTags } from "./ircLine.ts";

/** The time and msgid of a line, where the test does not look at them. */
const TAGS: LineTags = { time: 0, timeFromServer: false };

/**
 * A Membership with a host that keeps one server in memory and records what it
 * shows and logs, as "buffer: text" and "buffer: kind nick".
 */
function setup(...buffers: string[]) {
  const server = testServer("lab");
  for (const name of [STATUS_BUFFER, ...buffers]) addBuffer(server, testBuffer(name));
  const shown: string[] = [];
  /** The `event` of each Line shown, as "nick move", or "-" for none. */
  const moves: string[] = [];
  const logged: string[] = [];
  const own: string[] = [];
  const kicked: string[] = [];
  const host: MembershipHost = {
    server: () => server,
    cycling: () => false,
    show: (_id, buffer, m) => {
      shown.push(`${bufferKey(server, buffer)}: ${m.text}`);
      moves.push(m.event ? `${m.event.nick} ${m.event.move}` : "-");
    },
    log: (_id, buffer, _tags, v) => {
      // An Event the Log leaves out shows here too, so no test misses it.
      const e = eventOf(v, DEFAULT_CHANTYPES)?.event;
      logged.push(e ? `${buffer}: ${e.kind} ${e.nick}` : `${buffer}: (not logged)`);
    },
    openBuffer: (_id, name, kind) => {
      const key = bufferKey(server, name);
      if (!findBuffer(server, key)) addBuffer(server, createBuffer(name, kind));
      return findBuffer(server, bufferKey(server, name))!;
    },
    closeBuffer: (_id, name) => void removeBuffer(server, name),
    kicked: (_id, channel) => void kicked.push(channel),
    renameBuffer: (_id, from, to) => void renameBuffer(server, from, to),
    mergeBuffer: (_id, from, into) => void mergeBuffers(server, from, into),
    renameChannel: () => {},
    ownJoin: (_id, channel) => void own.push(channel),
    emit: () => {},
  };
  const users = new UserLists({ fold: (n) => nameKey(n, "rfc1459"), prefix: () => "(ov)@+", chanmodes: () => "beI,k,l,imnpst" });
  return { server, users, shown, moves, logged, own, kicked, m: new Membership(host) };
}

describe("Membership", () => {
  test("a join, part, and quit of someone else say who moved and how, so a run of them can fold", () => {
    const { users, moves, m } = setup("#rust");
    m.join("lab", users, { type: "join", nick: "alice", channel: "#rust" }, TAGS, false);
    m.join("lab", users, { type: "join", nick: "bob", channel: "#rust" }, TAGS, false);
    m.part("lab", users, { type: "part", nick: "alice", channel: "#rust", reason: "" }, TAGS);
    m.quit("lab", users, { type: "quit", nick: "bob", reason: "bye" }, TAGS);
    expect(moves).toEqual(["alice join", "bob join", "alice part", "bob quit"]);
  });

  test("a QUIT shows in each channel that person was in, and nowhere else", () => {
    const { users, shown, logged, m } = setup("#rust", "#bun", "#go");
    for (const ch of ["#rust", "#bun"]) m.join("lab", users, { type: "join", nick: "alice", channel: ch }, TAGS, false);
    shown.length = 0;
    logged.length = 0;
    m.quit("lab", users, { type: "quit", nick: "alice", reason: "bye" }, TAGS);
    expect(shown.sort()).toEqual(["#bun: alice quit (bye)", "#rust: alice quit (bye)"]);
    expect(logged.sort()).toEqual(["#bun: quit alice", "#rust: quit alice"]);
  });

  test("your own JOIN goes to the manager, and someone else's shows a line", () => {
    const { users, shown, own, m } = setup();
    m.join("lab", users, { type: "join", nick: "GOOSE", channel: "#rust" }, TAGS, false);
    m.join("lab", users, { type: "join", nick: "alice", channel: "#rust" }, TAGS, false);
    expect(own).toEqual(["#rust"]);
    expect(shown).toEqual(["#rust: alice joined #rust"]);
  });

  test("a JOIN a Bouncer replays is not written to the Log", () => {
    const { users, logged, m } = setup();
    m.join("lab", users, { type: "join", nick: "alice", channel: "#rust" }, TAGS, true);
    expect(logged).toEqual([]);
  });

  test("your own PART closes the Buffer; someone else's shows a line", () => {
    const { server, users, shown, m } = setup("#rust");
    m.part("lab", users, { type: "part", nick: "alice", channel: "#rust", reason: "" }, TAGS);
    expect(shown).toEqual(["#rust: alice left #rust"]);
    m.part("lab", users, { type: "part", nick: "goose", channel: "#rust", reason: "" }, TAGS);
    expect(findBuffer(server, "#rust")).toBeUndefined();
  });

  test("a KICK or TOPIC with no sender shows \"someone\", and is not logged, as in History", () => {
    const { users, shown, logged, m } = setup("#rust");
    m.join("lab", users, { type: "join", nick: "alice", channel: "#rust" }, TAGS, false);
    shown.length = 0;
    logged.length = 0;
    m.kick("lab", users, { type: "kick", channel: "#rust", nick: "alice", by: "", reason: "spam" }, TAGS);
    m.topic("lab", { type: "topic", nick: "", channel: "#rust", text: "new" }, TAGS);
    expect(shown).toEqual(["#rust: alice was kicked by someone (spam)", "#rust: someone changed the topic to: new"]);
    expect(logged).toEqual(["#rust: (not logged)", "#rust: (not logged)"]);
  });

  test("a kick of you marks the channel kicked and says so in it", () => {
    const { users, shown, kicked, m } = setup("#rust");
    m.kick("lab", users, { type: "kick", channel: "#rust", nick: "goose", by: "op", reason: "spam" }, TAGS);
    expect(kicked).toEqual(["#rust"]);
    expect(shown).toEqual(["#rust: op kicked you from #rust (spam)"]);
  });

  test("a NICK of yours changes your nick; someone's NICK moves their DM", () => {
    const { server, users, shown, m } = setup("alice");
    m.nick("lab", users, { type: "nick", from: "goose", to: "goose_" }, "goose", TAGS);
    expect(server.nick).toBe("goose_");
    m.nick("lab", users, { type: "nick", from: "alice", to: "alice2" }, "goose_", TAGS);
    expect(bufferNames(server)).toEqual([STATUS_BUFFER, "alice2"]);
    expect(shown.at(-1)).toBe("alice2: alice is now known as alice2");
  });

  test("a NICK onto an open DM merges the two DMs", () => {
    const { server, users, m } = setup("alice", "alice2");
    m.nick("lab", users, { type: "nick", from: "alice", to: "alice2" }, "goose", TAGS);
    expect(bufferNames(server)).toEqual([STATUS_BUFFER, "alice2"]);
  });

  test("the topic goes on a new Buffer object, so React sees it", () => {
    const { server, m } = setup("#rust");
    const before = findBuffer(server, "#rust");
    m.topicReply("lab", "#rust", "Rust talk");
    expect(findBuffer(server, "#rust")?.topic).toBe("Rust talk");
    expect(findBuffer(server, "#rust")).not.toBe(before);
  });

  test("the first topic of a join you did not type goes in the header only", () => {
    // Opening honk on a Bouncer joins every channel again.
    const { server, shown, m } = setup("#rust");
    m.topicReply("lab", "#rust", "Rust talk");
    expect(findBuffer(server, "#rust")?.topic).toBe("Rust talk");
    expect(shown).toEqual([]);
  });

  test("the topic of a channel you joined with /join shows", () => {
    const { shown, m } = setup("#rust");
    m.topicReply("lab", "#rust", "Rust talk", { joined: true });
    expect(shown).toEqual(["#rust: Topic: Rust talk"]);
  });

  test("a topic that replaces another shows, the same one again does not", () => {
    const { shown, m } = setup("#rust");
    m.topicReply("lab", "#rust", "Rust talk");
    m.topicReply("lab", "#rust", "Rust talk");
    m.topicReply("lab", "#rust", "Rust 2027");
    expect(shown).toEqual(["#rust: Topic: Rust 2027"]);
  });

  test("a topic set on a channel that had none shows", () => {
    // Someone set it while you were offline, and a reconnect joined again.
    const { shown, m } = setup("#rust");
    m.topicReply("lab", "#rust", "");
    m.topicReply("lab", "#rust", "Rust talk");
    expect(shown).toEqual(["#rust: Topic: Rust talk"]);
  });

  test("a topic you asked for with /topic shows even when it did not change", () => {
    const { shown, m } = setup("#rust");
    m.topicReply("lab", "#rust", "Rust talk");
    m.topicReply("lab", "#rust", "Rust talk", { asked: true });
    expect(shown).toEqual(["#rust: Topic: Rust talk"]);
  });

  test("no topic, when you asked with /topic, says so; on join it says nothing", () => {
    const { shown, m } = setup("#rust");
    m.topicReply("lab", "#rust", "", { joined: true });
    m.topicReply("lab", "#rust", "", { asked: true });
    expect(shown).toEqual(["#rust: No topic is set."]);
  });

  test("who set the topic, and when, shows after it", () => {
    const { shown, m } = setup("#rust");
    const setAt = new Date(2026, 10, 28, 14, 3).getTime() / 1000;
    m.topicSetBy("lab", "#rust", "alice!a@example.org", String(setAt));
    expect(shown).toEqual(["#rust: Set by alice on 2026-11-28 14:03"]);
  });

  test("a 333 without a time, or with one out of range, still says who set the topic", () => {
    const { shown, m } = setup("#rust");
    m.topicSetBy("lab", "#rust", "alice", "");
    m.topicSetBy("lab", "#rust", "alice", "99999999999999999");
    m.topicSetBy("lab", "#rust", "alice", "0");
    expect(shown).toEqual(["#rust: Set by alice", "#rust: Set by alice", "#rust: Set by alice"]);
  });

  test("NAMES fills the user list once its 366 comes", () => {
    const { server, users, m } = setup("#rust");
    users.namesReply("#rust", "@alice +bob carol");
    m.syncUsers("lab", users);
    expect(findBuffer(server, "#rust")?.users).toEqual([]);
    m.endOfNames(users, "#rust");
    m.syncUsers("lab", users);
    expect(findBuffer(server, "#rust")?.users.map((u) => u.prefix + u.nick)).toEqual(["@alice", "+bob", "carol"]);
  });

  test("a JOIN after your own JOIN and before its NAMES stays in the user list after the 366 (#543)", () => {
    const { server, users, m } = setup();
    m.join("lab", users, { type: "join", nick: "goose", channel: "#rust" }, TAGS, false);
    m.join("lab", users, { type: "join", nick: "dave", channel: "#rust" }, TAGS, false);
    users.namesReply("#rust", "@alice goose");
    m.endOfNames(users, "#rust");
    m.syncUsers("lab", users);
    expect(findBuffer(server, "#rust")?.users.map((u) => u.prefix + u.nick)).toEqual(["@alice", "dave", "goose"]);
  });
});

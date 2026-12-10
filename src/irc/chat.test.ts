import { describe, expect, test } from "bun:test";
import { buffer as testBuffer, server as testServer } from "../testFixtures.ts";
import { Chat, type ChatHost, type ChatView, isMentionIn } from "./chat.ts";
import { parseCtcp } from "./protocol/index.ts";
import { STATUS_BUFFER } from "./names.ts";
import type { LineTags } from "./ircLine.ts";

/** The time and msgid of a line, where the test does not look at them. */
const TAGS: LineTags = { time: 0, timeFromServer: false };

/**
 * A Chat whose host records each Line as "buffer: from text" and each Log row as "buffer: kind from".
 * `dms` are the DM Buffers open on the server.
 */
function setup(echoes: string[] = [], nick = "goose", statusmsg = "@+", highlights: string[] = [], dms: string[] = []) {
  const server = testServer("lab", dms.map((name) => testBuffer(name, { kind: "dm" })), { nick });
  const shown: string[] = [];
  const mentions: string[] = [];
  /** Lines for you: a Mention, or a line someone sent to you. */
  const forYou: string[] = [];
  const logged: string[] = [];
  const renamed: string[] = [];
  const echoTargets: string[] = [];
  const host: ChatHost = {
    server: () => server,
    show: (_id, buffer, m) => {
      shown.push(`${buffer}: ${m.from} ${m.text}`);
      if (m.isMention) mentions.push(m.text);
      if (m.isMention || m.toYou) forYou.push(m.text);
    },
    log: (_id, buffer, input) => void logged.push(`${buffer}: ${input.kind} ${input.from}`),
    renameBuffer: (_id, from, to) => void renamed.push(`${from} -> ${to}`),
    spoke: () => {},
    // An echo is taken when its text was sent from here.
    takeEcho: (_id, target, part) => {
      echoTargets.push(target);
      return echoes.includes(part.text);
    },
    statusmsg: () => statusmsg,
    isBot: () => false,
    namesYou: (_id, _buffer, text) => isMentionIn(server, text, highlights),
    relay: (_id, _source, _target, m) => m,
    hasBridges: () => false,
  };
  return { shown, mentions, forYou, logged, renamed, echoTargets, chat: new Chat(host) };
}

function line(type: "privmsg" | "notice", from: string, target: string, text: string): ChatView {
  const ctcp = parseCtcp(text);
  return { type, from, target, text, ...(ctcp ? { ctcp } : {}) };
}

describe("Chat", () => {
  test("a line that names you is a Mention, on rfc1459 too", () => {
    // rfc1459: "{" is the upper case of "[".
    const { mentions, chat } = setup([], "goose[m]");
    chat.privmsg("lab", line("privmsg", "alice", "#rust", "GOOSE{M}: hi"), TAGS);
    chat.privmsg("lab", line("privmsg", "alice", "#rust", "goose: hi"), TAGS);
    expect(mentions).toEqual(["GOOSE{M}: hi"]);
  });

  test("a line with a highlight word is a Mention: whole words, any case, spaces and regex characters", () => {
    const { mentions, chat } = setup([], "goose", "@+", ["honk", "deploy failed", "c++", "honk.js"]);
    const texts = [
      "anyone tried Honk?",
      "honking geese",
      "DEPLOY FAILED on web1",
      "deploy is failed",
      "I write c++.",
      "I write c+",
      "see honk.js",
      "see honkXjs",
    ];
    for (const text of texts) chat.privmsg("lab", line("privmsg", "alice", "#rust", text), TAGS);
    expect(mentions).toEqual(["anyone tried Honk?", "DEPLOY FAILED on web1", "I write c++.", "see honk.js"]);
  });

  test("your own line with a highlight word is no Mention; a DM line is for you without being one", () => {
    const { mentions, forYou, chat } = setup([], "goose", "@+", ["honk"]);
    chat.privmsg("lab", line("privmsg", "goose", "#rust", "honk is my client"), TAGS);
    chat.privmsg("lab", line("privmsg", "dave", "goose", "hi"), TAGS);
    chat.privmsg("lab", line("privmsg", "dave", "goose", "goose, try honk"), TAGS);
    expect(mentions).toEqual(["goose, try honk"]);
    expect(forYou).toEqual(["hi", "goose, try honk"]);
  });

  test("a DM goes to the Buffer of the sender, and takes their casing", () => {
    const { shown, forYou, renamed, chat } = setup();
    chat.privmsg("lab", line("privmsg", "Dave", "goose", "hi"), TAGS);
    expect(shown).toEqual(["Dave: Dave hi"]);
    expect(renamed).toEqual(["Dave -> Dave"]);
    expect(forYou).toEqual(["hi"]);
  });

  test("/me is an action; other CTCP queries are not shown", () => {
    const { shown, chat } = setup();
    chat.privmsg("lab", line("privmsg", "alice", "#rust", "\x01ACTION waves\x01"), TAGS);
    chat.privmsg("lab", line("privmsg", "alice", "goose", "\x01VERSION\x01"), TAGS);
    expect(shown).toEqual(["#rust: alice waves"]);
  });

  test("the echo of your own line is not shown again", () => {
    const { shown, chat } = setup(["sent from here"]);
    chat.privmsg("lab", line("privmsg", "goose", "#rust", "sent from here"), TAGS);
    chat.privmsg("lab", line("privmsg", "goose", "#rust", "sent from another client"), TAGS);
    expect(shown).toEqual(["#rust: goose sent from another client"]);
  });

  test("a notice to you shows in *status, and the Log keeps it in the DM", () => {
    const { shown, logged, chat } = setup();
    chat.notice("lab", line("notice", "NickServ", "goose", "You are now identified."), TAGS);
    expect(shown).toEqual([`${STATUS_BUFFER}: NickServ You are now identified.`]);
    expect(logged).toEqual(["NickServ: notice NickServ"]);
  });

  test("a notice to you shows in the DM with its sender when that DM is open", () => {
    const { shown, logged, chat } = setup([], "goose", "@+", [], ["NickServ"]);
    chat.notice("lab", line("notice", "NickServ", "goose", "You are now identified."), TAGS);
    expect(shown).toEqual(["NickServ: NickServ You are now identified."]);
    expect(logged).toEqual(["NickServ: notice NickServ"]);
  });

  test("a DM open under another case of the nick also takes the notice, and the sender's casing", () => {
    // The manager shows a line in the Buffer whose name matches, ignoring case.
    const { shown, renamed, chat } = setup([], "goose", "@+", [], ["nickserv"]);
    chat.notice("lab", line("notice", "NickServ", "goose", "You are now identified."), TAGS);
    expect(shown).toEqual(["NickServ: NickServ You are now identified."]);
    expect(renamed).toEqual(["NickServ -> NickServ"]);
  });

  test("a notice in an open DM is for you, as a message there is; in *status it is not", () => {
    const open = setup([], "goose", "@+", [], ["alice"]);
    open.chat.notice("lab", line("notice", "alice", "goose", "are you there?"), TAGS);
    expect(open.forYou).toEqual(["are you there?"]);
    expect(open.mentions).toEqual([]);
    const closed = setup();
    closed.chat.notice("lab", line("notice", "alice", "goose", "are you there?"), TAGS);
    expect(closed.forYou).toEqual([]);
  });

  test("a channel notice that names you is a Mention, as a message is (#707)", () => {
    const { mentions, chat } = setup();
    chat.notice("lab", line("notice", "buildbot", "#rust", "goose: build 512 failed"), TAGS);
    chat.notice("lab", line("notice", "buildbot", "#rust", "build 513 passed"), TAGS);
    chat.notice("lab", line("notice", "goose", "#rust", "goose: a note to myself"), TAGS);
    expect(mentions).toEqual(["goose: build 512 failed"]);
  });

  test("a sender named like *status (a ZNC module) is not taken for an open DM", () => {
    const server = setup();
    server.chat.notice("lab", line("notice", "*status", "goose", "Disconnected from IRC"), TAGS);
    expect(server.shown).toEqual([`${STATUS_BUFFER}: *status Disconnected from IRC`]);
  });

  test("a notice from the server itself is not written to the Log", () => {
    const { shown, logged, chat } = setup();
    chat.notice("lab", line("notice", "irc.lab", "goose", "Looking up your hostname"), TAGS);
    expect(shown.length).toBe(1);
    expect(logged).toEqual([]);
  });

  describe("a line to some members of a channel (@#rust)", () => {
    test("a message shows in the channel, marked with the prefix, and is kept there", () => {
      const { shown, logged, renamed, chat } = setup();
      chat.privmsg("lab", line("privmsg", "alice", "@#rust", "ops, kick the spammer"), TAGS);
      expect(shown).toEqual(["#rust: alice [@] ops, kick the spammer"]);
      expect(logged).toEqual(["#rust: message alice"]);
      expect(renamed).toEqual([]);
    });

    test("an action shows in the channel, marked", () => {
      const { shown, chat } = setup();
      chat.privmsg("lab", line("privmsg", "alice", "+#rust", "\x01ACTION waves\x01"), TAGS);
      expect(shown).toEqual(["#rust: alice [+] waves"]);
    });

    test("a notice shows in the channel, not in *status", () => {
      const { shown, logged, chat } = setup();
      chat.notice("lab", line("notice", "ChanServ", "@#rust", "goose was opped"), TAGS);
      expect(shown).toEqual(["#rust: ChanServ [@] goose was opped"]);
      expect(logged).toEqual(["#rust: notice ChanServ"]);
    });

    test("the server's STATUSMSG decides which characters count", () => {
      const { shown, chat } = setup([], "goose", "~&@%+");
      chat.privmsg("lab", line("privmsg", "alice", "%#rust", "halfops only"), TAGS);
      expect(shown).toEqual(["#rust: alice [%] halfops only"]);
    });

    test("your own line to @#rust is still found by its echo", () => {
      const { shown, echoTargets, chat } = setup(["for the ops"]);
      chat.privmsg("lab", line("privmsg", "goose", "@#rust", "for the ops"), TAGS);
      expect(shown).toEqual([]);
      expect(echoTargets).toEqual(["@#rust"]);
    });

    test("your own line to @#rust from another client stays in @#rust, where yours from here are", () => {
      const { shown, logged, chat } = setup();
      chat.privmsg("lab", line("privmsg", "goose", "@#rust", "from my phone"), TAGS);
      expect(shown).toEqual(["@#rust: goose from my phone"]);
      expect(logged).toEqual(["@#rust: message goose"]);
    });
  });
});

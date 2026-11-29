import { describe, expect, test } from "bun:test";
import { Chat, type ChatHost, type ChatView } from "./chat.ts";
import { parseCtcp } from "./protocol/index.ts";
import { STATUS_BUFFER } from "./names.ts";
import type { LineTags } from "./ircLine.ts";
import type { ServerState } from "../types.ts";

/** The time and msgid of a line, where the test does not look at them. */
const TAGS: LineTags = { time: 0, timeFromServer: false };

/** A Chat whose host records each Line as "buffer: from text" and each Log row as "buffer: kind from". */
function setup(echoes: string[] = [], nick = "goose", statusmsg = "@+") {
  const server = { id: "lab", nick, casemapping: "rfc1459", buffers: {}, bufferOrder: [] } as unknown as ServerState;
  const shown: string[] = [];
  const mentions: string[] = [];
  const logged: string[] = [];
  const renamed: string[] = [];
  const echoTargets: string[] = [];
  const host: ChatHost = {
    server: () => server,
    show: (_id, buffer, m) => {
      shown.push(`${buffer}: ${m.from} ${m.text}`);
      if (m.isMention) mentions.push(m.text);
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
  };
  return { shown, mentions, logged, renamed, echoTargets, chat: new Chat(host) };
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

  test("a DM goes to the Buffer of the sender, and takes their casing", () => {
    const { shown, mentions, renamed, chat } = setup();
    chat.privmsg("lab", line("privmsg", "Dave", "goose", "hi"), TAGS);
    expect(shown).toEqual(["Dave: Dave hi"]);
    expect(renamed).toEqual(["Dave -> Dave"]);
    expect(mentions).toEqual(["hi"]);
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

import { afterEach, describe, expect, jest, test } from "bun:test";
import { addBuffer, bufferKey, createBuffer, findBuffer, removeBuffer } from "./buffers.ts";
import { Demo, type DemoHost, demoServers } from "./demoMode.ts";
import { DEMO_NETWORKS, DEMO_NICK, DEMO_START } from "./demo.ts";
import { bufferKindFor, STATUS_BUFFER } from "./names.ts";
import { DEFAULT_CHANTYPES } from "./protocol/isupport.ts";
import type { MessageKind } from "../types.ts";
import { bufferNames } from "../testFixtures.ts";

/**
 * A Demo on the first demo server, with a host that records each Line as "buffer: text",
 * and "buffer: text (not sent)" for a line of yours that failed.
 */
function setup() {
  const server = demoServers(Date.now()).find((s) => s.id === DEMO_START.serverId)!;
  const shown: string[] = [];
  const focused: string[] = [];
  const host: DemoHost = {
    server: () => server,
    show: (_id, buffer, m) =>
      void shown.push(`${bufferKey(server, buffer)}: ${m.text}${m.delivery === "failed" ? " (not sent)" : ""}`),
    openBuffer: (_id, name, kind) => {
      if (!findBuffer(server, bufferKey(server, name))) addBuffer(server, createBuffer(name, kind ?? bufferKindFor(name, DEFAULT_CHANTYPES)));
      return findBuffer(server, bufferKey(server, name))!;
    },
    closeBuffer: (_id, name) => void removeBuffer(server, name),
    focus: (_id, name) => void focused.push(name),
    clearReadDivider: () => {},
  };
  const replies: string[] = [];
  const reply = (text: string, kind: MessageKind = "system") => void replies.push(`${kind}: ${text}`);
  const demo = new Demo(host);
  const run = (line: string, buffer = DEMO_START.buffer) => {
    const [cmd = "", ...args] = line.split(" ");
    return demo.command(cmd, args, args.join(" "), server, buffer, reply);
  };
  return { server, shown, focused, replies, demo, run };
}

describe("demoServers", () => {
  test("each demo network is a server with *status first and its Buffers in sidebar order", () => {
    const servers = demoServers(Date.now());
    expect(servers.map((s) => s.id)).toEqual(DEMO_NETWORKS.map((n) => n.id));
    const order = bufferNames(servers[0]);
    expect(order[0]).toBe(STATUS_BUFFER);
    expect(order).toHaveLength(DEMO_NETWORKS[0]!.buffers.length);
  });

  test("the start Buffer has no badge, and keeps its divider", () => {
    const { server } = setup();
    const start = findBuffer(server, DEMO_START.buffer)!;
    expect([start.unread, start.hasMention]).toEqual([0, false]);
    expect(start.firstUnreadId).toBeDefined();
  });

  test("a channel's user list has you in it, ops first", () => {
    const { server } = setup();
    const users = findBuffer(server, DEMO_START.buffer)!.users;
    expect(users.some((u) => u.nick === DEMO_NICK)).toBe(true);
    expect(users[0]!.prefix).toBe("@");
  });
});

describe("Demo.command", () => {
  test("/join opens the channel with you in it and puts it on screen", () => {
    const { server, shown, focused, run } = setup();
    expect(run("join new")).toBe(true);
    expect(findBuffer(server, "#new")?.users.map((u) => u.nick)).toEqual([DEMO_NICK]);
    expect(shown).toEqual(["#new: You joined #new"]);
    expect(focused).toEqual(["#new"]);
  });

  test("/nick changes your nick in every channel, on new Buffer objects", () => {
    const { server, replies, run } = setup();
    const before = findBuffer(server, DEMO_START.buffer);
    const next = `${DEMO_NICK}_`;
    run(`nick ${next}`);
    const after = findBuffer(server, DEMO_START.buffer)!;
    expect(server.nick).toBe(next);
    expect(after).not.toBe(before);
    expect(after.users.some((u) => u.nick === next)).toBe(true);
    expect(after.users.some((u) => u.nick === DEMO_NICK)).toBe(false);
    expect(replies).toEqual([`system: You are now known as ${next}`]);
  });

  test("/nick onto a nick in one of your channels is refused, as a server does with 433", () => {
    const { server, replies, run } = setup();
    const before = findBuffer(server, DEMO_START.buffer);
    run("nick BOB");
    expect(server.nick).toBe(DEMO_NICK);
    expect(findBuffer(server, DEMO_START.buffer)).toBe(before);
    expect(replies).toEqual(["error: The nick BOB is taken."]);
  });

  test("/nick onto the nick of someone you have a DM with is refused", () => {
    const { server, replies, run } = setup();
    removeBuffer(server, DEMO_START.buffer);
    run("nick alice");
    expect(server.nick).toBe(DEMO_NICK);
    expect(replies).toEqual(["error: The nick alice is taken."]);
  });

  test("/nick may change only the case of your own nick", () => {
    const { server, replies, run } = setup();
    const next = DEMO_NICK.toUpperCase();
    run(`nick ${next}`);
    expect(server.nick).toBe(next);
    const nicks = findBuffer(server, DEMO_START.buffer)!.users.map((u) => u.nick);
    expect(nicks).toContain(next);
    expect(nicks).not.toContain(DEMO_NICK);
    expect(replies).toEqual([`system: You are now known as ${next}`]);
  });

  test("/topic -delete clears the topic, as on a real server", () => {
    const { server, replies, run } = setup();
    run("topic Rust talk");
    run("topic -delete");
    expect(findBuffer(server, DEMO_START.buffer)!.topic).toBe("");
    expect(replies.at(-1)).toBe(`system: ${DEMO_NICK} cleared the topic`);
  });

  test("/topic -delete #channel clears that channel's topic, from *status too", () => {
    const { server, replies, run } = setup();
    run("topic Rust talk");
    run(`topic -delete ${DEMO_START.buffer}`, STATUS_BUFFER);
    expect(findBuffer(server, DEMO_START.buffer)!.topic).toBe("");
    expect(replies.at(-1)).toBe(`system: ${DEMO_NICK} cleared the topic`);
  });

  test("/topic #channel text sets that channel's topic, without its name, from *status too", () => {
    const { server, replies, run } = setup();
    run(`topic ${DEMO_START.buffer} Rust talk`, STATUS_BUFFER);
    expect(findBuffer(server, DEMO_START.buffer)!.topic).toBe("Rust talk");
    run(`topic ${DEMO_START.buffer}`, STATUS_BUFFER);
    expect(replies.at(-1)).toBe("system: Topic: Rust talk");
  });

  test("/connect says it does not work in the demo; /help goes to the normal handler", () => {
    const { replies, run } = setup();
    expect(run("connect irc.libera.chat")).toBe(true);
    expect(replies).toEqual([
      "error: /connect does not work in the offline demo. Quit and start honk without --demo.",
    ]);
    expect(run("help")).toBe(false);
  });

  test("/part in *status says to use it inside a channel", () => {
    const { server, replies, run } = setup();
    run("part", STATUS_BUFFER);
    expect(replies).toEqual(["error: Use /part inside a channel or DM."]);
    expect(findBuffer(server, STATUS_BUFFER)).toBeDefined();
  });

  test("/part of a channel you are not in says so, as a real server's 442 does", () => {
    const { server, shown, focused, replies, run } = setup();
    run("part #nothere");
    expect(replies).toEqual(["error: You are not in #nothere."]);
    expect(findBuffer(server, DEMO_START.buffer)).toBeDefined();
    expect(findBuffer(server, "#nothere")).toBeUndefined();
    expect([shown, focused]).toEqual([[], []]);
  });

  test("/part with a word that is not a channel leaves the channel you are in, as the real command does", () => {
    const { server, replies, run } = setup();
    run("part bye");
    expect(findBuffer(server, DEMO_START.buffer)).toBeUndefined();
    expect(replies).toEqual([]);
  });
});

describe("your lines in a channel you are not in", () => {
  afterEach(() => jest.useRealTimers());
  const refused = (buffer: string, text: string) => [
    `${buffer}: ${text} (not sent)`,
    `${buffer}: Your message was not sent to ${buffer}.`,
  ];

  test("/msg is refused, as a server does with 404, and nobody answers", () => {
    jest.useFakeTimers();
    const { server, shown, focused, run } = setup();
    run("msg #newchan hello");
    jest.advanceTimersByTime(5_000);
    expect(findBuffer(server, "#newchan")?.users).toEqual([]);
    expect(shown).toEqual(refused("#newchan", "hello"));
    expect(focused).toEqual(["#newchan"]);
  });

  test("a line typed there and /me are refused too", () => {
    const { server, shown, demo, run } = setup();
    run("msg #newchan");
    demo.say(server.id, "#newchan", "hi again");
    run("me waves", "#newchan");
    expect(shown).toEqual([...refused("#newchan", "hi again"), ...refused("#newchan", "waves")]);
  });

  test("/msg to a channel you are in is sent, and someone answers", () => {
    jest.useFakeTimers();
    const { shown, run } = setup();
    run(`msg ${DEMO_START.buffer} hello`);
    expect(shown).toEqual([`${DEMO_START.buffer}: hello`]);
    jest.advanceTimersByTime(5_000);
    expect(shown).toHaveLength(2);
  });

  test("/msg to a channel you joined after /nick is sent", () => {
    const { shown, run } = setup();
    run(`nick ${DEMO_NICK}_`);
    run("join #x");
    run("msg #x hello");
    expect(shown).toEqual(["#x: You joined #x", "#x: hello"]);
  });
});

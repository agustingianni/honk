import { describe, expect, test } from "bun:test";
import { addBuffer, bufferKey, createBuffer, removeBuffer } from "./buffers.ts";
import { Demo, type DemoHost, demoServers } from "./demoMode.ts";
import { DEMO_NETWORKS, DEMO_NICK, DEMO_START } from "./demo.ts";
import { bufferKindFor, STATUS_BUFFER } from "./names.ts";
import type { MessageKind } from "../types.ts";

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
      if (!server.buffers[bufferKey(server, name)]) addBuffer(server, createBuffer(name, kind ?? bufferKindFor(name)));
      return server.buffers[bufferKey(server, name)]!;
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
  return { server, shown, focused, replies, run };
}

describe("demoServers", () => {
  test("each demo network is a server with *status first and its Buffers in sidebar order", () => {
    const servers = demoServers(Date.now());
    expect(servers.map((s) => s.id)).toEqual(DEMO_NETWORKS.map((n) => n.id));
    const order = servers[0]!.bufferOrder;
    expect(order[0]).toBe(STATUS_BUFFER);
    expect(order).toHaveLength(DEMO_NETWORKS[0]!.buffers.length);
  });

  test("the start Buffer has no badge, and keeps its divider", () => {
    const { server } = setup();
    const start = server.buffers[DEMO_START.buffer]!;
    expect([start.unread, start.hasMention]).toEqual([0, false]);
    expect(start.firstUnreadId).toBeDefined();
  });

  test("a channel's user list has you in it, ops first", () => {
    const { server } = setup();
    const users = server.buffers[DEMO_START.buffer]!.users;
    expect(users.some((u) => u.nick === DEMO_NICK)).toBe(true);
    expect(users[0]!.prefix).toBe("@");
  });
});

describe("Demo.command", () => {
  test("/join opens the channel with you in it and puts it on screen", () => {
    const { server, shown, focused, run } = setup();
    expect(run("join new")).toBe(true);
    expect(server.buffers["#new"]?.users.map((u) => u.nick)).toEqual([DEMO_NICK]);
    expect(shown).toEqual(["#new: You joined #new"]);
    expect(focused).toEqual(["#new"]);
  });

  test("/msg to a channel you are not in is refused, as a server does with 404", () => {
    const { server, shown, focused, run } = setup();
    run("msg #newchan hello");
    expect(server.buffers["#newchan"]?.users).toEqual([]);
    expect(shown).toEqual(["#newchan: hello (not sent)", "#newchan: Your message was not sent to #newchan."]);
    expect(focused).toEqual(["#newchan"]);
  });

  test("/msg to a channel you are in sends the line", () => {
    const { shown, run } = setup();
    run(`msg ${DEMO_START.buffer} hello`);
    expect(shown).toEqual([`${DEMO_START.buffer}: hello`]);
  });

  test("/nick changes your nick in every channel, on new Buffer objects", () => {
    const { server, replies, run } = setup();
    const before = server.buffers[DEMO_START.buffer];
    const next = `${DEMO_NICK}_`;
    run(`nick ${next}`);
    const after = server.buffers[DEMO_START.buffer]!;
    expect(server.nick).toBe(next);
    expect(after).not.toBe(before);
    expect(after.users.some((u) => u.nick === next)).toBe(true);
    expect(after.users.some((u) => u.nick === DEMO_NICK)).toBe(false);
    expect(replies).toEqual([`system: You are now known as ${next}`]);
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
    expect(server.buffers[STATUS_BUFFER]).toBeDefined();
  });
});


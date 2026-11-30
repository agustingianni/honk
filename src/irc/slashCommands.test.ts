import { describe, expect, test } from "bun:test";
import { server as testServer } from "../testFixtures.ts";
import { Commands, type CommandHost } from "./slashCommands.ts";
import { addBuffer, createBuffer } from "./buffers.ts";
import { bufferKindFor, STATUS_BUFFER } from "./names.ts";
import { InvalidLineError, type Session } from "./protocol/index.ts";
import type { ServerConfig } from "../types.ts";

/**
 * Commands on one connected server "lab", typed in `buffer`. The host records each
 * reply as "kind: text" and each line the Session sends as "COMMAND params...".
 */
function setup(buffer = "#rust", caps: string[] = []) {
  const server = testServer("lab");
  for (const name of [STATUS_BUFFER, "#rust", "alice"]) addBuffer(server, createBuffer(name, bufferKindFor(name)));
  const sent: string[] = [];
  const replies: string[] = [];
  const closed: string[] = [];
  const asked: string[] = [];
  const cleared: string[] = [];
  const pins: string[] = [];
  const added: ServerConfig[] = [];
  const connected: string[] = [];
  const joining: string[] = [];
  const link = { up: true };
  const session = {
    caps: new Set(caps),
    send: (command: string, params: string[]) => void sent.push([command, ...params].join(" ")),
    sendRaw: (line: string) => {
      if (line.includes("\n")) throw new InvalidLineError("a line can't hold a line break");
      sent.push(line);
    },
    // Cuts every text to 5 bytes, so a cut is easy to see.
    fit: (_command: string, _target: string, text: string) => text.slice(0, 5),
    // In every channel: /join alone has nothing to rejoin.
    isIn: () => true,
    join: (channels: { name: string }[]) => {
      sent.push(`JOIN ${channels.map((c) => c.name).join(",")}`);
      return { refused: [] };
    },
  } as unknown as Session;
  const host: CommandHost = {
    active: () => ({ serverId: "lab", buffer }),
    server: () => server,
    servers: () => [server],
    session: () => (link.up ? session : undefined),
    isTrying: () => true,
    show: (_id, _buffer, m) => void replies.push(`${m.kind}: ${m.text}`),
    showFrom: (_id, kind, text) => void replies.push(`${kind}: ${text}`),
    openBuffer: () => {},
    close: (_id, name, reason) => void closed.push(reason ? `${name} (${reason})` : name),
    closeServer: () => true,
    saveServer: () => [],
    pin: (_id, name) => !pins.includes(name) && pins.push(name) > 0,
    unpin: (_id, name) => pins.includes(name) && pins.splice(pins.indexOf(name), 1).length > 0,
    reopenServer: () => false,
    kickedKey: () => undefined,
    focus: () => {},
    joining: (_id, channel) => void joining.push(channel),
    askingTopic: (_id, channel) => void asked.push(channel),
    askingModes: (_id, channel) => void asked.push(`modes ${channel}`),
    askingMotd: () => void asked.push("motd"),
    split: (_session, _target, _kind, text) => [text],
    send: (_id, _session, target, kind, text) => void sent.push(`${kind} ${target} ${text}`),
    pending: () => [],
    connect: (id) => void connected.push(id),
    addServer: (config) => void added.push(config),
    disconnect: () => {},
    disconnectAll: () => {},
    startDemo: () => {},
    demoCommand: () => false,
    emit: () => {},
    cleared: (serverId: string, name: string) => void cleared.push(`${serverId}/${name}`),
  };
  return { server, sent, replies, closed, asked, cleared, pins, added, connected, joining, link, commands: new Commands(host) };
}

describe("Commands", () => {
  test("/clear empties the buffer and says which one, so honk does not fill it again", () => {
    const { server, cleared, commands } = setup();
    commands.run("clear");
    expect(server.buffers["#rust"]!.messages).toEqual([]);
    expect(cleared).toEqual(["lab/#rust"]);
  });

  test("/join adds # to a bare name and sends one JOIN for all channels", () => {
    const { sent, commands } = setup();
    commands.run("join go,#bun");
    expect(sent).toEqual(["JOIN #go,#bun"]);
  });

  test("/join with no channel shows how to use it", () => {
    const { replies, commands } = setup();
    commands.run("join");
    expect(replies).toEqual([expect.stringMatching(/^error: Usage: \/join /)]);
  });

  test("/part in a DM closes it without sending anything", () => {
    const { sent, closed, commands } = setup("alice");
    commands.run("part");
    expect(closed).toEqual(["alice"]);
    expect(sent).toEqual([]);
  });

  test("a topic too long for one line is cut, and the reply says so", () => {
    const { sent, replies, commands } = setup();
    commands.run("topic Rust talk, all day");
    expect(sent).toEqual(["TOPIC #rust Rust "]);
    expect(replies).toEqual(["system: The topic was too long for one line, so honk cut it to 5 bytes."]);
  });

  test("/topic with no text asks for the topic and says that you asked", () => {
    const { sent, asked, commands } = setup();
    commands.run("topic");
    expect(sent).toEqual(["TOPIC #rust"]);
    expect(asked).toEqual(["#rust"]);
  });

  test("/raw MODE #channel asks for its modes; a mode change does not", () => {
    const { sent, asked, commands } = setup();
    commands.run("raw MODE #rust");
    commands.run("raw mode #go");
    commands.run("raw MODE #rust +b *!*@spam");
    commands.run("raw MODE goose +i");
    commands.run("raw MODE #a,#b");
    expect(asked).toEqual(["modes #rust", "modes #go"]);
    expect(sent.length).toBe(5);
  });

  test("/me in *status says to use it inside a channel or DM", () => {
    const { replies, commands } = setup(STATUS_BUFFER);
    commands.run("me waves");
    expect(replies).toEqual(["error: Use /me inside a channel or DM."]);
  });

  test("/msg to a name that starts with \":\" is refused", () => {
    const { sent, replies, commands } = setup();
    commands.run("msg :alice hi");
    expect(sent).toEqual([]);
    expect(replies).toEqual(['error: Can\'t send to ":alice": a nick or channel name can\'t start with ":".']);
  });

  test("/history on a server without chathistory says it can't", () => {
    const { replies, commands } = setup();
    commands.run("history");
    expect(replies).toEqual(["error: This server does not keep history, so /history can't load older messages."]);
  });

  test("a line the Session refuses is said in the Buffer, not thrown", () => {
    const { replies, commands } = setup();
    commands.run("raw PRIVMSG #rust :a\nQUIT");
    expect(replies).toEqual(["error: Can't send that line: a line can't hold a line break."]);
  });

  test("/pin and /unpin act on the buffer you are in", () => {
    const { pins, replies, commands } = setup("alice");
    commands.run("pin");
    expect(pins).toEqual(["alice"]);
    commands.run("unpin");
    expect(pins).toEqual([]);
    expect(replies).toEqual([]);
  });

  test("/pin in *status, /pin on a pinned buffer and /unpin on an unpinned one each say why in one line", () => {
    const status = setup(STATUS_BUFFER);
    status.commands.run("pin");
    expect(status.replies).toEqual(["error: *status cannot be pinned."]);
    expect(status.pins).toEqual([]);

    const { pins, replies, commands } = setup("#rust");
    commands.run("unpin");
    commands.run("pin");
    commands.run("pin");
    expect(replies).toEqual(["system: #rust is not pinned.", "system: #rust is already pinned."]);
    expect(pins).toEqual(["#rust"]);
  });

  test("/pin with a name says that it takes none, and pins nothing", () => {
    const { pins, replies, commands } = setup("#rust");
    commands.run("pin alice");
    expect(replies).toEqual(["error: /pin takes no name: it acts on the buffer you are in."]);
    expect(pins).toEqual([]);
  });

  test("an unknown command points to /help, and /quit returns quit", () => {
    const { replies, commands } = setup();
    commands.run("frobnicate");
    expect(replies).toEqual(["error: /frobnicate is not a command. Type /help to list the commands."]);
    expect(commands.run("quit")).toBe("quit");
  });

  describe("/connect", () => {
    test("takes what the OverTheWire page says, and a URL, as the same server", () => {
      for (const line of ["connect -ssl ircs.overthewire.org 6697", "connect ircs://ircs.overthewire.org/"]) {
        const { added, replies, commands } = setup(STATUS_BUFFER);
        commands.run(line);
        expect(replies).toEqual([]);
        expect(added).toMatchObject([{ host: "ircs.overthewire.org", port: 6697, tls: true, nick: "goose" }]);
      }
    });

    test("joins the channels it names after login", () => {
      const { added, commands } = setup(STATUS_BUFFER);
      commands.run("connect ircs.overthewire.org #wargames alex");
      expect(added).toMatchObject([{ host: "ircs.overthewire.org", nick: "alex", channels: ["#wargames"] }]);
    });

    test("an unknown flag is an error, not a host", () => {
      const { added, replies, commands } = setup(STATUS_BUFFER);
      commands.run("connect -sssl ircs.overthewire.org");
      expect(added).toEqual([]);
      expect(replies).toEqual([
        "error: Unknown option -sssl. Usage: /connect [-notls] <host|ircs://url> [port] [nick] [#channel...]",
      ]);
    });

    test("on a connected server, a channel joins with no reconnect", () => {
      const { sent, connected, server, commands } = setup(STATUS_BUFFER);
      commands.run("connect 127.0.0.1 #new");
      expect(sent).toEqual(["JOIN #new"]);
      expect(connected).toEqual([]);
      expect(server.config.channels).toEqual(["#new"]);
    });

    test("a request for TLS never picks the same host without TLS", () => {
      const { server, added, connected, commands } = setup(STATUS_BUFFER);
      server.config = { ...server.config, port: 6667, tls: false };
      commands.run("connect -ssl 127.0.0.1");
      expect(connected).toEqual([]);
      expect(added).toMatchObject([{ host: "127.0.0.1", port: 6697, tls: true }]);
    });

    test("on a known server that is down, a named channel joins again, also one closed in this run", () => {
      const { server, connected, joining, sent, link, commands } = setup(STATUS_BUFFER);
      server.config = { ...server.config, channels: ["#a"] };
      link.up = false;
      commands.run("connect 127.0.0.1 #a #b");
      expect(server.config.channels).toEqual(["#a", "#b"]);
      expect(joining).toEqual(["#a", "#b"]);
      expect(connected).toEqual(["lab"]);
      expect(sent).toEqual([]);
    });

    test("-notls host port, as the no-TLS stop says, switches that server to plain text", () => {
      const { server, added, connected, commands } = setup(STATUS_BUFFER);
      server.config = { ...server.config, port: 7000, tls: true, channels: ["#a"] };
      commands.run("connect -notls 127.0.0.1 7000");
      expect(added).toEqual([]);
      expect(connected).toEqual(["lab"]);
      expect(server.config).toMatchObject({ port: 7000, tls: false, channels: ["#a"] });
    });

    test("on a known server, a new nick reconnects", () => {
      const { connected, server, commands } = setup(STATUS_BUFFER);
      commands.run("connect 127.0.0.1 alex");
      expect(connected).toEqual(["lab"]);
      expect(server.config.nick).toBe("alex");
    });
  });
});

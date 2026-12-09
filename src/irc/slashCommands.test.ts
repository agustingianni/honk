import { describe, expect, test } from "bun:test";
import { buffer as testBuffer, server as testServer } from "../testFixtures.ts";
import { fakeClock } from "../fakeClock.ts";
import { CtcpQueries } from "./ctcpQueries.ts";
import { holdsPassword } from "./commands.ts";
import { Commands, type CommandHost } from "./slashCommands.ts";
import { pinByCommand } from "./trust.ts";
import { addBuffer, findBuffer } from "./buffers.ts";
import { STATUS_BUFFER } from "./names.ts";
import { InvalidLineError, type Session } from "./protocol/index.ts";
import { Isupport } from "./protocol/isupport.ts";
import type { ServerConfig } from "../types.ts";

/**
 * Commands on one connected server "lab", typed in `buffer`. The host records each
 * reply as "kind: text" and each line the Session sends as "COMMAND params...".
 */
function setup(buffer = "#rust", caps: string[] = []) {
  const server = testServer("lab");
  for (const name of [STATUS_BUFFER, "#rust", "alice"]) addBuffer(server, testBuffer(name));
  const sent: string[] = [];
  const replies: string[] = [];
  const closed: string[] = [];
  const asked: string[] = [];
  const cleared: string[] = [];
  const pins: string[] = [];
  const added: ServerConfig[] = [];
  const connected: string[] = [];
  const joining: string[] = [];
  // `safe`: a password may go out on this link (Session.passwordSafe).
  const link = { up: true, safe: true };
  const registering: string[] = [];
  const trusted: string[] = [];
  let pinnedByCommand = false;
  const isupport = new Isupport();
  // The hosts honk saw, by nick, for /ban.
  const hosts: Record<string, string> = { bob: "bob.example.org" };
  const ctcpQueries = new CtcpQueries({ show: () => {} }, fakeClock(42));
  // A cap with its value, as "draft/account-registration=email-required".
  const offered = new Map(caps.map((c) => [c.split("=")[0]!, c.split("=").slice(1).join("=")]));
  const session = {
    caps: { has: (c: string) => offered.has(c), offered },
    get passwordSafe() {
      return link.safe;
    },
    isupport,
    send: (command: string, params: string[]) => sent.push([command, ...params].join(" ")) > 0,
    sendRaw: (line: string) => {
      if (line.includes("\n")) throw new InvalidLineError("a line can't hold a line break");
      sent.push(line);
    },
    // Room for a MODE line's "+bb mask mask", as with a 60-byte prefix.
    room: (command: string, target: string) => 510 - 60 - `${command} ${target} :`.length,
    // Cuts every text to 5 bytes, so a cut is easy to see.
    fit: (_command: string, _target: string, text: string) => text.slice(0, 5),
    // In every channel: /join alone has nothing to rejoin.
    isIn: () => true,
    channels: [{ name: "#rust" }, { name: "#go" }],
    // Refuses a channel named #bad..., as the real one refuses a name the server can't take.
    join: (channels: { name: string }[]) => {
      const ok = channels.filter((c) => !c.name.startsWith("#bad"));
      if (ok.length > 0) sent.push(`JOIN ${ok.map((c) => c.name).join(",")}`);
      return { refused: channels.filter((c) => !ok.includes(c)).map((c) => ({ name: c.name, reason: "bad name" })) };
    },
  } as unknown as Session;
  const host: CommandHost = {
    setIgnoreList: () => [],
    active: () => ({ serverId: "lab", buffer }),
    server: () => server,
    servers: () => [server],
    session: () => (link.up ? session : undefined),
    isTrying: () => true,
    show: (_id, _buffer, m) => void replies.push(`${m.kind}: ${m.text}`),
    showFrom: (_id, kind, text) => void replies.push(`${kind}: ${text}`),
    showNotice: (kind, text) => void replies.push(`${kind}: ${text}`),
    welcomeNick: () => "goose",
    clearNotices: () => {},
    openBuffer: () => {},
    close: (_id, name, reason) => void closed.push(reason ? `${name} (${reason})` : name),
    closeServer: () => true,
    saveServer: () => [],
    checkForUpdate: async () => [],
    pin: (_id, name) => !pins.includes(name) && pins.push(name) > 0,
    unpin: (_id, name) => pins.includes(name) && pins.splice(pins.indexOf(name), 1).length > 0,
    reopenServer: () => undefined,
    // The manager's rule (trust.ts), on the one server this fake has; other ids are noted.
    trust: (id, fingerprint) => {
      trusted.push(`${id} ${fingerprint}`);
      if (id !== "lab") return { kind: "same" };
      const pinning = pinByCommand(server.config, fingerprint, { fromCommand: pinnedByCommand, keep: "config" });
      if (pinning.kind === "set") {
        server.config = pinning.config;
        pinnedByCommand = true;
        replies.push(`system: ${pinning.text}`);
      }
      return pinning;
    },
    joinKey: () => undefined,
    useKeys: () => {},
    focus: () => {},
    joining: (_id, channel) => void joining.push(channel),
    asking: (_id, kind, name) => void asked.push(`${kind} ${name}`),
    hostOf: (_id, nick) => hosts[nick],
    dcc: (_id, words) => [{ text: `dcc ${words.join(" ")}`, kind: "system" }],
    dccSay: () => undefined,
    registering: (_id, password) => void registering.push(password),
    // The real CtcpQueries, on a clock that says 42.
    askingCtcp: (id, nick, command, text) => {
      asked.push(`ctcp ${nick} ${command}`);
      return ctcpQueries.ask(id, nick, command, text);
    },
    leaveAll: (id) => void sent.push(`leaveAll ${id}`),
    cycle: (_id, channel, reason) => {
      sent.push(`cycle ${channel}${reason ? ` ${reason}` : ""}`);
      return reason.slice(0, 5);
    },
    askingMotd: () => void asked.push("motd"),
    askingAway: (_id, text) => void asked.push(text ? `away ${text}` : "away"),
    typedNick: () => {},
    split: (_session, _target, _kind, text) => [text],
    send: (_id, _session, target, kind, text) => sent.push(`${kind} ${target} ${text}`) > 0,
    askOlder: () => {},
    connect: (id) => void connected.push(id),
    addServer: (config) => void added.push(config),
    disconnect: () => {},
    disconnectAll: () => {},
    startDemo: () => {},
    demoCommand: () => false,
    emit: () => {},
    cleared: (serverId: string, name: string) => void cleared.push(`${serverId}/${name}`),
  };
  return { server, isupport, sent, replies, closed, asked, cleared, pins, added, connected, joining, link, trusted, registering, commands: new Commands(host) };
}

describe("names from other IRC clients", () => {
  test("/quote is /raw: the line goes out as typed", () => {
    const { sent, commands } = setup(STATUS_BUFFER);
    expect(commands.run("quote PRIVMSG #rust :hi there")).toBeUndefined();
    expect(sent).toEqual(["PRIVMSG #rust :hi there"]);
  });

  test("/server is not /connect: in irssi and HexChat its third word is a password, which /connect would send as your nick", () => {
    const { connected, added, sent, commands } = setup(STATUS_BUFFER);
    expect(commands.run("server irc.example.org 6667 s3cret")).toBe("refused");
    expect(commands.run("server list")).toBe("refused");
    expect([...connected, ...added.map((c) => c.host), ...sent]).toEqual([]);
  });

  test("/ns and /cs message NickServ and ChanServ", () => {
    const { sent, commands } = setup(STATUS_BUFFER);
    expect(commands.run("ns identify goose hunter2")).toBeUndefined();
    expect(commands.run("cs op #rust")).toBeUndefined();
    expect(sent).toEqual(["message NickServ identify goose hunter2", "message ChanServ op #rust"]);
  });

  test("/ns and /cs with no text say how to use them, and the input keeps the line", () => {
    const { sent, replies, commands } = setup(STATUS_BUFFER);
    expect(commands.run("ns")).toBe("refused");
    expect(commands.run("cs  ")).toBe("refused");
    expect(replies).toEqual(["error: Usage: /ns <command>", "error: Usage: /cs <command>"]);
    expect(sent).toEqual([]);
  });
});

describe("/echo", () => {
  test("shows the text in the buffer you are in, and sends nothing", () => {
    const { sent, replies, commands } = setup();
    expect(commands.run("echo deploy at 5")).toBeUndefined();
    expect(replies).toEqual(["system: deploy at 5"]);
    expect(sent).toEqual([]);
  });

  test("keeps the spaces as typed, also at the start", () => {
    const { replies, commands } = setup();
    commands.run("echo a  b");
    commands.run("echo    (o.o)");
    expect(replies).toEqual(["system: a  b", "system:    (o.o)"]);
  });

  test("only spaces is no text", () => {
    const { replies, commands } = setup();
    expect(commands.run("echo    ")).toBe("refused");
    expect(replies).toEqual(["error: Usage: /echo <text>"]);
  });

  test("with no text, says how to use it, and the input keeps the line", () => {
    const { replies, commands } = setup();
    expect(commands.run("echo")).toBe("refused");
    expect(replies).toEqual(["error: Usage: /echo <text>"]);
  });

  test("works when the server is not connected", () => {
    const { link, replies, commands } = setup();
    link.up = false;
    commands.run("echo offline note");
    expect(replies).toEqual(["system: offline note"]);
  });
});

describe("Commands", () => {
  test("/clear empties the buffer and says which one, so honk does not fill it again", () => {
    const { server, cleared, commands } = setup();
    commands.run("clear");
    expect(findBuffer(server, "#rust")!.messages).toEqual([]);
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

  describe("TOPICLEN, AWAYLEN, KICKLEN and NICKLEN (#371)", () => {
    test("a topic at TOPICLEN is set; one byte over is refused, and nothing is sent", () => {
      const { isupport, sent, replies, commands } = setup();
      isupport.apply(["goose", "TOPICLEN=4", "are supported"]);
      commands.run("topic abcd");
      commands.run("topic abcde");
      expect(sent).toEqual(["TOPIC #rust abcd"]);
      expect(replies).toEqual(["error: The topic can be at most 4 bytes here; this one is 5."]);
    });

    test("an away message at AWAYLEN is set; one byte over is refused, and honk does not wait for its reply", () => {
      const { isupport, sent, asked, replies, commands } = setup();
      isupport.apply(["goose", "AWAYLEN=5", "are supported"]);
      commands.run("away lunch");
      commands.run("away dinner");
      commands.run("away");
      expect(sent).toEqual(["AWAY lunch", "AWAY"]);
      expect(asked).toEqual(["away lunch", "away"]);
      expect(replies).toEqual(["error: The away message can be at most 5 bytes here; this one is 6."]);
    });

    test("a nick at NICKLEN is sent; one byte over is refused", () => {
      const { isupport, sent, replies, commands } = setup();
      isupport.apply(["goose", "NICKLEN=5", "are supported"]);
      commands.run("nick gosling");
      commands.run("nick gooze");
      expect(sent).toEqual(["NICK gooze"]);
      expect(replies).toEqual(["error: The nick can be at most 5 bytes here; this one is 7."]);
    });

    test("a kick reason over KICKLEN is refused before /kickban bans anyone; a short one goes out", () => {
      const { isupport, sent, replies, commands } = setup();
      isupport.apply(["goose", "KICKLEN=4", "are supported"]);
      commands.run("kick bob spam");
      commands.run("kick bob spam!");
      commands.run("kickban bob flood");
      commands.run("kick bob");
      expect(sent).toEqual(["KICK #rust bob spam", "KICK #rust bob"]);
      expect(replies).toEqual([
        "error: The kick reason can be at most 4 bytes here; this one is 5.",
        "error: The kick reason can be at most 4 bytes here; this one is 5.",
      ]);
    });

    test("the limit counts UTF-8 bytes, not characters", () => {
      const { isupport, sent, replies, commands } = setup();
      isupport.apply(["goose", "TOPICLEN=4", "are supported"]);
      // "caé" is 3 characters and 4 bytes; "café" is 4 characters and 5 bytes.
      commands.run("topic caé");
      commands.run("topic café");
      expect(sent).toEqual(["TOPIC #rust caé"]);
      expect(replies).toEqual(["error: The topic can be at most 4 bytes here; this one is 5."]);
    });

    test("without the tokens, long text goes out as before", () => {
      const { sent, replies, commands } = setup();
      const long = "x".repeat(500);
      commands.run(`away ${long}`);
      commands.run(`nick ${long}`);
      // The test Session's fit cuts every topic and reason to 5 bytes for one line.
      commands.run(`topic ${long}`);
      commands.run(`kick bob ${long}`);
      expect(sent).toEqual([`AWAY ${long}`, `NICK ${long}`, "TOPIC #rust xxxxx", "KICK #rust bob xxxxx"]);
      expect(replies).toEqual([
        "system: The topic was too long for one line, so honk cut it to 5 bytes.",
        "system: The reason was too long for one line, so honk cut it to 5 bytes.",
      ]);
    });

    test("/kickban of a mask says so first, even with a reason over KICKLEN", () => {
      const { isupport, sent, replies, commands } = setup();
      isupport.apply(["goose", "KICKLEN=4", "are supported"]);
      commands.run("kickban *!*@spam.net flooding");
      expect(sent).toEqual([]);
      expect(replies).toEqual(["error: /kickban takes a nick, not a mask. Usage: /kickban <nick> [reason]"]);
    });
  });

  test("/topic with no text asks for the topic and says that you asked", () => {
    const { sent, asked, commands } = setup();
    commands.run("topic");
    expect(sent).toEqual(["TOPIC #rust"]);
    expect(asked).toEqual(["topic #rust"]);
  });

  test("/topic #channel text sets that channel's topic, without its name (#428)", () => {
    const { sent, commands } = setup();
    // fit cuts every text to 5 bytes in this setup.
    commands.run("topic #go Go 1.24");
    expect(sent).toEqual(["TOPIC #go Go 1."]);
  });

  test("/topic #channel text works from *status too", () => {
    const { sent, replies, commands } = setup(STATUS_BUFFER);
    commands.run("topic #go Go");
    expect(sent).toEqual(["TOPIC #go Go"]);
    expect(replies).toEqual([]);
  });

  test("/topic #channel alone asks for that channel's topic", () => {
    const { sent, asked, commands } = setup(STATUS_BUFFER);
    commands.run("topic #go");
    expect(sent).toEqual(["TOPIC #go"]);
    expect(asked).toEqual(["topic #go"]);
  });

  test("a topic that starts with a channel name names the channel twice", () => {
    const { sent, commands } = setup();
    commands.run("topic #rust #go");
    expect(sent).toEqual(["TOPIC #rust #go"]);
  });

  test("a first word that is no channel on this server is part of the topic", () => {
    const { server, sent, commands } = setup();
    commands.run("topic &ops ok");
    // On a server with CHANTYPES=#, "&ops" is no channel.
    server.chantypes = "#";
    commands.run("topic &ops ok");
    expect(sent).toEqual(["TOPIC &ops ok", "TOPIC #rust &ops "]);
  });

  test("a first word with a comma is a list, not a channel, so it is part of the topic", () => {
    const { sent, commands } = setup();
    commands.run("topic #a,#b");
    commands.run("topic -delete #a,#b");
    expect(sent).toEqual(["TOPIC #rust #a,#b", "TOPIC #rust -dele"]);
  });

  test("/topic text outside a channel still says to use it inside one", () => {
    const { sent, replies, commands } = setup(STATUS_BUFFER);
    commands.run("topic hello");
    expect(sent).toEqual([]);
    expect(replies).toEqual(["error: Use /topic inside a channel."]);
  });

  test("/topic -delete clears this channel's topic (#183)", () => {
    const { sent, replies, asked, commands } = setup();
    commands.run("topic -delete");
    expect(sent).toEqual(["TOPIC #rust "]);
    expect(replies).toEqual([]);
    expect(asked).toEqual([]);
  });

  test("/topic -delete #channel clears that channel's topic, from any buffer", () => {
    const { sent, commands } = setup(STATUS_BUFFER);
    commands.run("topic -delete #go");
    expect(sent).toEqual(["TOPIC #go "]);
  });

  test("a topic that only starts with -delete is set as the topic", () => {
    const { sent, commands } = setup();
    // fit cuts every text to 5 bytes in this setup.
    commands.run("topic -delete me");
    commands.run("topic -delete #go now");
    expect(sent).toEqual(["TOPIC #rust -dele", "TOPIC #rust -dele"]);
  });

  test("/topic -delete alone outside a channel says to use it inside one", () => {
    const { sent, replies, commands } = setup("alice");
    commands.run("topic -delete");
    expect(sent).toEqual([]);
    expect(replies).toEqual(["error: Use /topic inside a channel."]);
  });

  test("/raw MODE #channel or MODE <your nick> asks for the modes; a mode change does not", () => {
    const { sent, asked, commands } = setup();
    commands.run("raw MODE #rust");
    commands.run("raw mode #go");
    commands.run("raw MODE #rust +b *!*@spam");
    commands.run("raw MODE goose +i");
    commands.run("raw MODE #a,#b");
    commands.run("raw MODE #rust +b");
    commands.run("raw MODE #rust +eI");
    commands.run("raw MODE goose");
    // Not someone else's: no 221 answers it.
    commands.run("raw MODE alice");
    expect(asked).toEqual(["modes #rust", "modes #go", "bans #rust", "excepts #rust", "invex #rust", "modes goose"]);
    expect(sent.length).toBe(9);
  });

  describe("channel moderation (#175)", () => {
    test("/op, /deop, /voice and /devoice send one MODE line for all the nicks", () => {
      const { sent, replies, commands } = setup();
      commands.run("op alice bob carol");
      commands.run("deop alice");
      commands.run("voice alice bob");
      commands.run("devoice carol");
      expect(sent).toEqual(["MODE #rust +ooo alice bob carol", "MODE #rust -o alice", "MODE #rust +vv alice bob", "MODE #rust -v carol"]);
      // The mode Event, or the server's error, shows the result.
      expect(replies).toEqual([]);
    });

    test("/halfop and /dehalfop send +h and -h on a server with halfops, in one line", () => {
      const { isupport, sent, replies, commands } = setup();
      isupport.apply(["goose", "PREFIX=(qaohv)~&@%+", "are supported"]);
      commands.run("halfop alice bob");
      commands.run("dehalfop alice");
      expect(sent).toEqual(["MODE #rust +hh alice bob", "MODE #rust -h alice"]);
      expect(replies).toEqual([]);
    });

    test("on a server without halfops, /halfop and /dehalfop say so, and send nothing", () => {
      const { sent, replies, commands } = setup();
      commands.run("halfop alice");
      commands.run("dehalfop alice");
      // Before the usage: adding a nick would not help.
      commands.run("halfop");
      expect(sent).toEqual([]);
      expect(replies).toEqual(["error: lab has no halfops.", "error: lab has no halfops.", "error: lab has no halfops."]);
    });

    test("more nicks than MODES allows go out in several lines; 3 without MODES, all with MODES alone", () => {
      const { isupport, sent, commands } = setup();
      commands.run("op a b c d e");
      isupport.apply(["goose", "MODES=4", "are supported"]);
      commands.run("voice a b c d e");
      isupport.apply(["goose", "MODES", "are supported"]);
      commands.run("deop a b c d e");
      expect(sent).toEqual([
        "MODE #rust +ooo a b c",
        "MODE #rust +oo d e",
        "MODE #rust +vvvv a b c d",
        "MODE #rust +v e",
        "MODE #rust -ooooo a b c d e",
      ]);
    });

    test("/ban bans *!*@host when honk knows the host, else nick!*@*, and a mask as typed", () => {
      const { sent, commands } = setup();
      commands.run("ban bob");
      commands.run("ban dave");
      commands.run("ban *!*@spam.net");
      commands.run("ban troll!*@*");
      commands.run("unban dave *!*@spam.net");
      expect(sent).toEqual([
        "MODE #rust +b *!*@bob.example.org",
        "MODE #rust +b dave!*@*",
        "MODE #rust +b *!*@spam.net",
        "MODE #rust +b troll!*@*",
        "MODE #rust -bb dave!*@* *!*@spam.net",
      ]);
    });

    test("/unban of a nick removes both masks /ban may have set: honk may have learned the host since", () => {
      const { sent, commands } = setup();
      commands.run("unban bob");
      expect(sent).toEqual(["MODE #rust -bb *!*@bob.example.org bob!*@*"]);
    });

    test("with no MODES limit, a long list still goes out in lines of at most 510 bytes", () => {
      const { isupport, sent, replies, commands } = setup();
      isupport.apply(["goose", "MODES", "are supported"]);
      const masks = Array.from({ length: 40 }, (_, i) => `*!*@host${i}.${"x".repeat(20)}.example.org`);
      commands.run(`ban ${masks.join(" ")}`);
      expect(replies).toEqual([]);
      expect(sent.length).toBeGreaterThan(1);
      expect(sent.every((l) => Buffer.byteLength(l) <= 510)).toBe(true);
      expect(sent.flatMap((l) => l.split(" ").slice(3))).toEqual(masks);
    });

    test("/kick sends the reason as typed, or none, and says when it cut a long one", () => {
      const { sent, replies, commands } = setup();
      commands.run("kick bob");
      commands.run("kick bob no spam");
      // fit cuts every text to 5 bytes in this setup.
      commands.run("kick bob  stop  it now");
      expect(sent).toEqual(["KICK #rust bob", "KICK #rust bob no sp", "KICK #rust bob stop "]);
      expect(replies).toEqual([
        "system: The reason was too long for one line, so honk cut it to 5 bytes.",
        "system: The reason was too long for one line, so honk cut it to 5 bytes.",
      ]);
    });

    test("/invite asks to the channel you are in, or the one you name, from anywhere", () => {
      const { sent, commands } = setup();
      commands.run("invite dave");
      commands.run("invite dave #go");
      commands.run("invite #go");
      expect(sent).toEqual(["INVITE dave #rust", "INVITE dave #go"]);
      const status = setup(STATUS_BUFFER);
      status.commands.run("invite dave #go");
      expect(status.sent).toEqual(["INVITE dave #go"]);
    });

    test("/mode alone asks for the modes; /mode with modes changes them, here or on a target", () => {
      const { server, sent, asked, commands } = setup();
      commands.run("mode");
      commands.run("mode +m");
      commands.run("mode b");
      commands.run("mode #go");
      commands.run("mode #go +k secret");
      commands.run(`mode ${server.nick} +i`);
      commands.run(`mode ${server.nick}`);
      expect(sent).toEqual([
        "MODE #rust",
        "MODE #rust +m",
        "MODE #rust b",
        "MODE #go",
        "MODE #go +k secret",
        `MODE ${server.nick} +i`,
        `MODE ${server.nick}`,
      ]);
      // "/mode b" asks for the ban list, so the list shows.
      expect(asked).toEqual(["modes #rust", "bans #rust", "modes #go", `modes ${server.nick}`]);
    });

    test("/umode changes your own modes, and /umode alone asks for them, from any buffer", () => {
      const { server, sent, asked, commands } = setup(STATUS_BUFFER);
      commands.run("umode +w");
      commands.run("umode -i+x");
      commands.run("umode");
      expect(sent).toEqual([`MODE ${server.nick} +w`, `MODE ${server.nick} -i+x`, `MODE ${server.nick}`]);
      expect(asked).toEqual([`modes ${server.nick}`]);
    });

    test("/banlist asks for a list of this channel with its letter, the bans by default", () => {
      const { isupport, sent, asked, replies, commands } = setup();
      isupport.apply(["goose", "CHANMODES=eIbq,k,flj,mnt", "EXCEPTS", "INVEX", "are supported"]);
      for (const line of ["banlist", "banlist b", "banlist e", "banlist I", "banlist q"]) commands.run(line);
      expect(sent).toEqual(["MODE #rust +b", "MODE #rust +b", "MODE #rust +e", "MODE #rust +I", "MODE #rust +q"]);
      expect(asked).toEqual(["bans #rust", "bans #rust", "excepts #rust", "invex #rust", "quiets #rust"]);
      expect(replies).toEqual([]);
    });

    test("/banlist uses the letters EXCEPTS and INVEX name, and says when the server has no such list", () => {
      const { isupport, sent, replies, commands } = setup();
      // The RFC's "beI": no quiets.
      commands.run("banlist q");
      isupport.apply(["goose", "CHANMODES=bXY,k,l,mnt", "EXCEPTS=X", "INVEX=Y", "are supported"]);
      commands.run("banlist e");
      commands.run("banlist I");
      expect(sent).toEqual(["MODE #rust +X", "MODE #rust +Y"]);
      expect(replies).toEqual(["error: lab has no list of quiets."]);
    });

    test("/banlist takes one letter it knows, and only in a channel", () => {
      const { sent, replies, commands } = setup();
      commands.run("banlist x");
      commands.run("banlist i");
      commands.run("banlist b e");
      const dm = setup("alice");
      dm.commands.run("banlist");
      expect(sent).toEqual([]);
      expect(replies).toEqual(Array(3).fill("error: Usage: /banlist [b|e|I|q]"));
      expect(dm.replies).toEqual(["error: Use /banlist inside a channel."]);
    });

    test("/kickban bans first, then kicks, with the reason; a mask is refused: it names nobody to kick", () => {
      const { sent, replies, commands } = setup();
      commands.run("kickban bob");
      commands.run("kickban dave spam");
      commands.run("kickban *!*@spam.net");
      expect(sent).toEqual([
        "MODE #rust +b *!*@bob.example.org",
        "KICK #rust bob",
        "MODE #rust +b dave!*@*",
        "KICK #rust dave spam",
      ]);
      expect(replies).toEqual(["error: /kickban takes a nick, not a mask. Usage: /kickban <nick> [reason]"]);
    });

    test("/cycle leaves and joins this channel, and says when it cut the reason", () => {
      const { sent, replies, commands } = setup();
      commands.run("cycle");
      commands.run("cycle back soon");
      expect(sent).toEqual(["cycle #rust", "cycle #rust back soon"]);
      expect(replies).toEqual(["system: The reason was too long for one line, so honk cut it to 5 bytes."]);
    });

    test("each command with no nick shows its usage, and sends nothing", () => {
      const { isupport, sent, replies, commands } = setup();
      isupport.apply(["goose", "PREFIX=(qaohv)~&@%+", "are supported"]);
      for (const cmd of ["kick", "kickban", "op", "deop", "halfop", "dehalfop", "voice", "devoice", "ban", "unban", "invite"]) commands.run(cmd);
      expect(sent).toEqual([]);
      expect(replies).toEqual([
        "error: Usage: /kick <nick> [reason]",
        "error: Usage: /kickban <nick> [reason]",
        "error: Usage: /op <nick>...",
        "error: Usage: /deop <nick>...",
        "error: Usage: /halfop <nick>...",
        "error: Usage: /dehalfop <nick>...",
        "error: Usage: /voice <nick>...",
        "error: Usage: /devoice <nick>...",
        "error: Usage: /ban <nick|mask>...",
        "error: Usage: /unban <nick|mask>...",
        "error: Usage: /invite <nick> [#channel]",
      ]);
    });

    test("outside a channel, each says that it needs one", () => {
      for (const buffer of [STATUS_BUFFER, "alice"]) {
        const { sent, replies, commands } = setup(buffer);
        for (const cmd of ["kick bob", "kickban bob", "cycle", "op bob", "deop bob", "halfop bob", "dehalfop bob", "voice bob", "devoice bob", "ban bob", "unban bob", "mode +m", "mode"]) {
          commands.run(cmd);
        }
        commands.run("invite bob");
        expect(sent).toEqual([]);
        expect(replies).toEqual([
          "error: Use /kick inside a channel.",
          "error: Use /kickban inside a channel.",
          "error: Use /cycle inside a channel.",
          "error: Use /op inside a channel.",
          "error: Use /deop inside a channel.",
          "error: Use /halfop inside a channel.",
          "error: Use /dehalfop inside a channel.",
          "error: Use /voice inside a channel.",
          "error: Use /devoice inside a channel.",
          "error: Use /ban inside a channel.",
          "error: Use /unban inside a channel.",
          "error: Use /mode inside a channel. Usage: /mode [#channel|nick] [modes]",
          "error: Use /mode inside a channel. Usage: /mode [#channel|nick] [modes]",
          "error: Use /invite inside a channel. Usage: /invite <nick> [#channel]",
        ]);
      }
    });

    test("not connected: each says so, and sends nothing", () => {
      const { sent, replies, link, commands } = setup();
      link.up = false;
      for (const cmd of ["kick bob", "kickban bob", "cycle", "op bob", "ban bob", "mode", "invite bob"]) commands.run(cmd);
      expect(sent).toEqual([]);
      expect(replies.every((r) => r.startsWith("error: Not connected"))).toBe(true);
    });

    test("they are all in /help, which completion and the omnibox read too", () => {
      const { replies, commands } = setup();
      commands.run("help");
      for (const name of ["kick", "kickban", "cycle", "mode", "op", "deop", "halfop", "dehalfop", "voice", "devoice", "ban", "unban", "invite"]) {
        expect(replies.some((r) => r.startsWith(`system: /${name} `))).toBe(true);
      }
    });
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

  test("/away with a text sets you away, and /away alone brings you back", () => {
    const { sent, asked, commands } = setup();
    commands.run("away out for lunch");
    commands.run("away");
    expect(sent).toEqual(["AWAY out for lunch", "AWAY"]);
    expect(asked).toEqual(["away out for lunch", "away"]);
  });

  test("/away while not connected says so and sends nothing", () => {
    const { sent, replies, link, commands } = setup();
    link.up = false;
    commands.run("away lunch");
    expect(sent).toEqual([]);
    expect(replies).toEqual([expect.stringMatching(/^error: Not connected to /)]);
  });

  test("/notice sends a notice to a nick or a channel, as a chat line", () => {
    const { sent, commands } = setup(STATUS_BUFFER);
    commands.run("notice alice the build is green");
    commands.run("notice #rust  two  spaces");
    expect(sent).toEqual(["notice alice the build is green", "notice #rust two  spaces"]);
  });

  test("/notice without a target or a text shows how to use it", () => {
    const { sent, replies, commands } = setup();
    commands.run("notice");
    commands.run("notice alice");
    expect(sent).toEqual([]);
    expect(replies).toEqual([
      "error: Usage: /notice <nick|#channel> <text>",
      "error: Usage: /notice <nick|#channel> <text>",
    ]);
  });

  test("/away and /notice are in the command table, for /help, completion and the omnibox", () => {
    const { replies, commands } = setup();
    commands.run("help");
    expect(replies).toContain("system: /away [text] - Set yourself away. With no text, come back");
    expect(replies).toContain("system: /notice <nick|#channel> <text> - Send a notice");
  });

  test("/help with a command shows its syntax, all it does, its aliases and an example", () => {
    const { replies, commands } = setup();
    commands.run("help part");
    expect(replies).toEqual([
      "system: /part [#channel] [reason]",
      "system: Leave a channel, or close this DM.",
      "system: Also: /p, /leave",
      "system: Example: /part #rust bye",
    ]);
    replies.length = 0;
    commands.run("help /j");
    expect(replies[0]).toBe("system: /join <#channel>[,#more] [key]");
    replies.length = 0;
    commands.run("help frobnicate");
    expect(replies).toEqual(["error: No command /frobnicate. Type /help for the list."]);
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
        "error: Unknown option -sssl. Usage: /connect [-notls] [-fingerprint <sha256>] <host|ircs://url> [port] [nick] [#channel...]",
      ]);
    });

    test("a URL with a space in its channel is an error, and adds no server (#471)", () => {
      const { added, sent, replies, commands } = setup(STATUS_BUFFER);
      commands.run("connect ircs://ircs.overthewire.org/#war%20games");
      expect(added).toEqual([]);
      expect(sent).toEqual([]);
      expect(replies).toEqual([expect.stringContaining("The link's channel has a space.")]);
    });

    test("/reconnect, as other clients spell it, connects this server again", () => {
      const { added, connected, replies, commands } = setup(STATUS_BUFFER);
      commands.run("reconnect");
      expect(replies).toEqual([]);
      expect(added).toEqual([]);
      expect(connected).toEqual(["lab"]);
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

    test("an irc:// link to a TLS server keeps its TLS and port: the link is not -notls", () => {
      for (const link of ["irc://127.0.0.1/", "irc://127.0.0.1:7000/"]) {
        const { server, added, connected, commands } = setup(STATUS_BUFFER);
        server.config = { ...server.config, port: 7000, tls: true };
        commands.run(`connect ${link}`);
        expect(added).toEqual([]);
        expect(connected).toEqual(["lab"]);
        expect(server.config).toMatchObject({ port: 7000, tls: true });
      }
    });

    test("an irc:// link to a host honk does not know is plain text on 6667", () => {
      const { added, commands } = setup(STATUS_BUFFER);
      commands.run("connect irc://irc.example.org/");
      expect(added).toMatchObject([{ host: "irc.example.org", port: 6667, tls: false }]);
    });

    test("on a known server, a new nick reconnects", () => {
      const { connected, server, commands } = setup(STATUS_BUFFER);
      commands.run("connect 127.0.0.1 alex");
      expect(connected).toEqual(["lab"]);
      expect(server.config.nick).toBe("alex");
    });
  });

  describe("/trust and /connect -fingerprint (#180)", () => {
    const PIN = "6C:BA:6D:CD:E5:AB:D0:54:7F:7A:A8:64:8D:84:76:76:EC:53:1F:4A:C7:0B:76:CE:34:03:05:B8:2D:E5:F2:A2";
    const OTHER = "68:CA:63:B8:56:22:FA:EA:27:9F:79:56:91:D3:84:81:31:EA:22:17:E1:72:C5:0C:4C:DA:87:9A:13:60:55:1E";
    const trusting = (pin: string) =>
      `system: Trusting the certificate ${pin} for 127.0.0.1 until honk quits.\nTo keep it, add this to the server in your config:\n  "tlsFingerprint": "${pin}"`;

    test("/trust pins this server's certificate and connects again", () => {
      const { server, connected, replies, commands } = setup(STATUS_BUFFER);
      commands.run(`trust ${PIN.replaceAll(":", "").toLowerCase()}`);
      expect(server.config.tlsFingerprint).toBe(PIN);
      expect(connected).toEqual(["lab"]);
      expect(replies).toEqual([trusting(PIN)]);
    });

    test("a pin a command set can be changed, for a value typed wrong", () => {
      const { server, connected, commands } = setup(STATUS_BUFFER);
      commands.run(`trust ${PIN}`);
      commands.run(`trust ${OTHER}`);
      expect(server.config.tlsFingerprint).toBe(OTHER);
      expect(connected).toEqual(["lab", "lab"]);
    });

    test("a pin from the config is never changed by a command", () => {
      const { server, connected, replies, commands } = setup(STATUS_BUFFER);
      server.config = { ...server.config, tlsFingerprint: PIN };
      // Refused, so the input keeps the line (#420).
      for (const line of [`trust ${OTHER}`, `connect 127.0.0.1 -fingerprint ${OTHER}`]) expect(commands.run(line)).toBe("refused");
      expect(server.config.tlsFingerprint).toBe(PIN);
      expect(connected).toEqual([]);
      const refused =
        `error: Your config trusts the certificate ${PIN} for 127.0.0.1, and honk won't change that from a command: ` +
        "a new certificate can mean someone is between you and the server.\n" +
        'Check the fingerprint on the server itself, then change "tlsFingerprint" in your config and start honk again.';
      expect(replies).toEqual([refused, refused]);
    });

    test("/trust with the pin a live connection already has does not reconnect it", () => {
      const { server, connected, replies, commands } = setup(STATUS_BUFFER);
      server.config = { ...server.config, tlsFingerprint: PIN };
      commands.run(`trust ${PIN}`);
      expect(connected).toEqual([]);
      expect(replies).toEqual([]);
    });

    test("/trust says what is wrong: no value, a bad value, a server without TLS", () => {
      const { server, connected, replies, commands } = setup(STATUS_BUFFER);
      commands.run("trust");
      commands.run("trust abc");
      server.config = { ...server.config, tls: false };
      commands.run(`trust ${PIN}`);
      expect(connected).toEqual([]);
      expect(server.config.tlsFingerprint).toBeUndefined();
      expect(replies).toEqual([
        "error: honk has no rejected certificate of 127.0.0.1 to trust. Usage: /trust [sha256-fingerprint]",
        'error: abc is not a SHA-256 fingerprint, such as "6C:BA:6D:...:F2:A2" (64 hex digits). Usage: /trust [sha256-fingerprint]',
        "error: 127.0.0.1 is set to plain text, so it has no certificate to trust.",
      ]);
    });

    test("/trust alone pins the certificate honk just rejected", () => {
      const { server, connected, replies, commands } = setup(STATUS_BUFFER);
      server.rejectedFingerprint = PIN;
      commands.run("trust");
      expect(server.config.tlsFingerprint).toBe(PIN);
      expect(connected).toEqual(["lab"]);
      expect(replies).toEqual([trusting(PIN)]);
    });

    test("a fingerprint written with spaces, as some dialogs show it, works", () => {
      const { server, commands } = setup(STATUS_BUFFER);
      commands.run(`trust ${PIN.replaceAll(":", " ")}`);
      expect(server.config.tlsFingerprint).toBe(PIN);
    });

    test("/connect -fingerprint on a known plain-text server is refused: the pin would never be checked", () => {
      const { server, connected, replies, commands } = setup(STATUS_BUFFER);
      server.config = { ...server.config, port: 7000, tls: false };
      commands.run(`connect 127.0.0.1 -fingerprint ${PIN}`);
      expect(server.config.tlsFingerprint).toBeUndefined();
      expect(connected).toEqual([]);
      expect(replies).toEqual(["error: 127.0.0.1 is set to plain text, so it has no certificate to trust."]);
    });

    test("/trust on a server with no host says so", () => {
      const { server, connected, replies, commands } = setup(STATUS_BUFFER);
      server.config = { ...server.config, host: "" };
      commands.run(`trust ${PIN}`);
      expect(server.config.tlsFingerprint).toBeUndefined();
      expect(connected).toEqual([]);
      expect(replies).toEqual(["error: Connect to a server first: /trust pins the certificate of the server you are on."]);
    });

    test("/connect -fingerprint adds a new server, pins it, then connects it", () => {
      const { added, trusted, connected, commands } = setup(STATUS_BUFFER);
      commands.run(`connect bnc.home.example +6697 -fingerprint ${PIN}`);
      expect(added).toMatchObject([{ host: "bnc.home.example", port: 6697, tls: true, autoConnect: false }]);
      const id = added[0]!.id;
      expect(trusted).toEqual([`${id} ${PIN}`]);
      expect(connected).toEqual([id]);
    });

    test("/connect -fingerprint with the pin a live server has joins a channel with no reconnect", () => {
      const { server, sent, connected, commands } = setup(STATUS_BUFFER);
      server.config = { ...server.config, tlsFingerprint: PIN };
      commands.run(`connect 127.0.0.1 -fingerprint ${PIN} #new`);
      expect(sent).toEqual(["JOIN #new"]);
      expect(connected).toEqual([]);
    });

    test("/connect -fingerprint on a known server pins it and connects again", () => {
      const { server, connected, commands } = setup(STATUS_BUFFER);
      commands.run(`connect 127.0.0.1 -fingerprint ${PIN}`);
      expect(server.config.tlsFingerprint).toBe(PIN);
      expect(connected).toEqual(["lab"]);
    });
  });
});

describe("/ctcp and /ping (#366)", () => {
  test("/ctcp sends the command upper-cased, with its words as typed", () => {
    const { sent, asked, commands } = setup();
    commands.run("ctcp bob version");
    commands.run("ctcp bob clientinfo");
    commands.run("ctcp Bob userinfo  two  spaces");
    expect(sent).toEqual([
      "PRIVMSG bob \x01VERSION\x01",
      "PRIVMSG bob \x01CLIENTINFO\x01",
      "PRIVMSG Bob \x01USERINFO two  spaces\x01",
    ]);
    expect(asked).toEqual(["ctcp bob VERSION", "ctcp bob CLIENTINFO", "ctcp Bob USERINFO"]);
  });

  test("/ping sends a CTCP PING with the time in ms, as /ctcp PING does", () => {
    const { sent, commands } = setup();
    commands.run("ping bob");
    commands.run("ctcp bob ping");
    expect(sent).toEqual(["PRIVMSG bob \x01PING 42\x01", "PRIVMSG bob \x01PING 42\x01"]);
  });

  test("without a nick or a command, they say how to use them, and send nothing", () => {
    const { sent, replies, commands } = setup();
    commands.run("ctcp");
    commands.run("ctcp bob");
    commands.run("ping");
    expect(replies).toEqual([
      "error: Usage: /ctcp <nick> <COMMAND> [args]",
      "error: Usage: /ctcp <nick> <COMMAND> [args]",
      "error: Usage: /ping <nick>",
    ]);
    expect(sent).toEqual([]);
  });

  test("a channel, its ops, several nicks, an action, or no connection sends nothing", () => {
    const { sent, replies, link, commands } = setup();
    commands.run("ping #rust");
    commands.run("ping @#rust");
    commands.run("ctcp bob,alice version");
    commands.run("ctcp bob action waves");
    link.up = false;
    commands.run("ping bob");
    expect(replies.slice(0, 3)).toEqual([
      "error: /ping asks one person, not a channel. Usage: /ping <nick>",
      "error: /ping asks one person, not a channel. Usage: /ping <nick>",
      "error: /ctcp asks one person, not a channel. Usage: /ctcp <nick> <COMMAND> [args]",
    ]);
    expect(replies[3]).toBe("error: Use /me to send an action.");
    expect(replies[4]).toStartWith("error: ");
    expect(sent).toEqual([]);
  });
});

describe("/register and /verify (#380)", () => {
  const CAP = "draft/account-registration";

  test("/register sends REGISTER for your nick, and keeps the password for the login", () => {
    const { sent, replies, registering, commands } = setup("#rust", [CAP]);
    commands.run("register goose@example.org hunter2");
    commands.run("register * correct horse battery");
    expect(sent).toEqual(["REGISTER * goose@example.org hunter2", "REGISTER * * correct horse battery"]);
    expect(registering).toEqual(["hunter2", "correct horse battery"]);
    expect(replies).toEqual([]);
  });

  test("/verify sends VERIFY with the account and the code", () => {
    const { sent, replies, commands } = setup("#rust", [CAP]);
    commands.run("verify goose 39281");
    commands.run("verify 39281");
    expect(sent).toEqual(["VERIFY goose 39281"]);
    expect(replies).toEqual(["error: Usage: /verify <account> <code>"]);
  });

  test("without the cap, nothing goes out and honk says why", () => {
    const { sent, replies, commands } = setup("#rust");
    commands.run("register goose@example.org hunter2");
    commands.run("verify goose 39281");
    expect(sent).toEqual([]);
    expect(replies).toEqual([
      "error: lab does not let honk create an account. Its NickServ may: /msg NickServ HELP REGISTER",
      "error: lab does not let honk create an account. Its NickServ may: /msg NickServ HELP REGISTER",
    ]);
  });

  test("email-required without an email sends nothing", () => {
    const { sent, replies, registering, commands } = setup("#rust", [`${CAP}=before-connect,email-required`]);
    commands.run("register * hunter2");
    expect(sent).toEqual([]);
    expect(registering).toEqual([]);
    expect(replies).toEqual(["error: This server needs an email address: /register <email> <password>"]);
  });

  test("a wrong first word or a missing password sends nothing, and the error never holds the password", () => {
    const { sent, replies, commands } = setup("#rust", [CAP]);
    commands.run("register hunter2 extra");
    commands.run("register goose@example.org");
    commands.run("register");
    expect(sent).toEqual([]);
    expect(replies.join("\n")).not.toContain("hunter2");
    expect(replies).toEqual([
      "error: The first word must be your email address, or * for none. Usage: /register <email|*> <password>",
      "error: Usage: /register <email|*> <password>",
      "error: Usage: /register <email|*> <password>",
    ]);
  });

  test("the password lengths of the cap are checked before anything goes out", () => {
    const { sent, replies, commands } = setup("#rust", [`${CAP}=min-password-length=8,max-password-length=12`]);
    commands.run("register * short");
    commands.run("register * much-too-long-for-it");
    commands.run("register * just-right");
    expect(replies).toEqual([
      "error: The password is too short: this server needs at least 8 bytes.",
      "error: The password is too long: this server takes at most 12 bytes.",
    ]);
    expect(sent).toEqual(["REGISTER * * just-right"]);
  });

  test("a password never goes out on a plain-text link to a public address", () => {
    const { sent, replies, link, commands } = setup("#rust", [CAP]);
    link.safe = false;
    commands.run("register * hunter2");
    expect(sent).toEqual([]);
    expect(replies).toEqual(["error: The connection to lab has no TLS, so honk will not send a password on it. Connect with TLS first."]);
  });
});

describe("/knock, /oper, /setname and /join 0 (#374)", () => {
  test("/knock sends KNOCK with the message as typed, when the server offers KNOCK", () => {
    const { isupport, sent, replies, commands } = setup("#rust");
    isupport.apply(["goose", "KNOCK", "are supported"]);
    commands.run("knock #secret");
    // The fake fit cuts every text to 5 bytes.
    commands.run("knock #secret let me in");
    expect(sent).toEqual(["KNOCK #secret", "KNOCK #secret let m"]);
    expect(replies).toEqual([expect.stringMatching(/^system: The message was too long for one line/)]);
  });

  test("/knock without a channel shows its usage, and without KNOCK in 005 it sends nothing", () => {
    const { isupport, sent, replies, commands } = setup("#rust");
    commands.run("knock #secret");
    isupport.apply(["goose", "KNOCK", "are supported"]);
    commands.run("knock");
    commands.run("knock secret");
    expect(replies).toEqual([
      "error: lab does not offer KNOCK.\nTo send it anyway, type:\n  /raw KNOCK #secret",
      "error: Usage: /knock <#channel> [message]",
      "error: Usage: /knock <#channel> [message]",
    ]);
    expect(sent).toEqual([]);
  });

  test("/oper sends OPER with the whole password, and shows its usage when one is missing", () => {
    const { sent, replies, commands } = setup(STATUS_BUFFER);
    commands.run("oper goose correct horse");
    commands.run("oper");
    commands.run("oper goose");
    expect(sent).toEqual(["OPER goose correct horse"]);
    expect(replies).toEqual(["error: Usage: /oper <name> <password>", "error: Usage: /oper <name> <password>"]);
  });

  test("holdsPassword finds the lines the trace or the Log would hide, and no other", () => {
    const secret = [
      "/oper admin x",
      "/OPER admin correct horse",
      "/raw oper admin x",
      "/raw PASS hunter2",
      "/raw PRIVMSG NickServ :IDENTIFY goose hunter2",
      "/msg NickServ IDENTIFY goose hunter2",
      "/query nickserv register pw me@example.org",
      "/register * hunter2",
      "/verify goose 39281",
      "/raw REGISTER * * hunter2",
      "/raw verify goose 39281",
      "/quote PASS hunter2",
      "/ns IDENTIFY goose hunter2",
      "/NS identify hunter2",
      "/cs SET #honk PASSWORD hunter2",
    ];
    const plain = ["/oper", "/register", "/operator x", "/raw REGISTER", "/msg alice register", "/msg bob /oper x", "oper admin x", "/raw operx y", "/msg NickServ INFO goose", "/msg alice identify yourself", "/quote WHO #rust", "/ns INFO goose", "/cs OP #honk", "/ns"];
    expect(secret.filter((l) => !holdsPassword(l))).toEqual([]);
    expect(plain.filter(holdsPassword)).toEqual([]);
  });

  test("/setname sends SETNAME with the setname cap, and says the server lacks it otherwise", () => {
    const on = setup("#rust", ["setname"]);
    on.commands.run("setname Goose the Bird");
    on.commands.run("setname");
    expect(on.sent).toEqual(["SETNAME Goose the Bird"]);
    expect(on.replies).toEqual(["error: Usage: /setname <real name>"]);

    const off = setup("#rust");
    off.commands.run("setname Goose");
    expect(off.sent).toEqual([]);
    expect(off.replies).toEqual(["error: lab does not let you change your real name: it has no setname capability."]);
  });

  test("/join 0 asks first, and only /join 0 as the next command leaves every channel", () => {
    const { sent, replies, commands } = setup("#rust");
    commands.run("join 0");
    expect(sent).toEqual([]);
    expect(replies).toEqual(["system: Leave all 2 channels on lab? Type /join 0 again to leave."]);
    commands.run("j 0");
    expect(sent).toEqual(["leaveAll lab"]);

    // Another command, or a chat line, in between drops the question.
    sent.length = 0;
    commands.run("join 0");
    commands.run("whois bob");
    commands.run("join 0");
    commands.textSent();
    commands.run("join 0");
    expect(sent).toEqual(["WHOIS bob"]);
  });
});

describe("/who, /whowas and /names (#365)", () => {
  test("/who and /names ask about the channel you are in, or the one you name", () => {
    const { sent, asked, commands } = setup();
    commands.run("who");
    commands.run("who *.example.org");
    commands.run("names");
    commands.run("names #go");
    commands.run("whowas bob");
    expect(sent).toEqual(["WHO #rust", "WHO *.example.org", "NAMES #rust", "NAMES #go", "WHOWAS bob"]);
    expect(asked).toEqual(["who #rust", "who *.example.org", "names #rust", "names #go", "whowas bob"]);
  });

  test("/who and /names outside a channel, and /whowas without one nick, say how to use them", () => {
    const { sent, asked, replies, commands } = setup(STATUS_BUFFER);
    commands.run("who");
    commands.run("names");
    commands.run("names #a,#b");
    commands.run("whowas");
    commands.run("whowas bob,alice");
    expect(replies).toEqual([
      "error: Use /who inside a channel, or name a channel or a mask. Usage: /who [#channel|mask]",
      "error: Use /names inside a channel, or name one channel. Usage: /names [#channel]",
      "error: Use /names inside a channel, or name one channel. Usage: /names [#channel]",
      "error: Usage: /whowas <nick>",
      "error: /whowas looks up one nick. Usage: /whowas <nick>",
    ]);
    expect(sent).toEqual([]);
    expect(asked).toEqual([]);
  });

  test("/raw WHO, WHOWAS and NAMES ask as the commands do; a WHOX WHO and a NAMES of several channels do not", () => {
    const { sent, asked, commands } = setup();
    commands.run("raw WHO #rust");
    commands.run("raw WHO #rust %nuh");
    commands.run("raw WHO #go o");
    commands.run("raw WHOWAS bob 5");
    commands.run("raw NAMES #go");
    commands.run("raw NAMES #a,#b");
    commands.run("raw NAMES bob");
    expect(asked).toEqual(["who #rust", "who #go", "whowas bob", "names #go"]);
    expect(sent.length).toBe(7);
  });
});

describe("a command that only shows an error is refused, so the input keeps it (#420)", () => {
  test("a /topic over TOPICLEN is refused; one that is sent is not", () => {
    const { isupport, commands } = setup();
    isupport.apply(["goose", "TOPICLEN=4", "are supported"]);
    expect(commands.run("topic abcde")).toBe("refused");
    expect(commands.run("topic abcd")).toBeUndefined();
  });

  test("/kick with no nick is refused", () => {
    const { sent, replies, commands } = setup();
    expect(commands.run("kick")).toBe("refused");
    expect(sent).toEqual([]);
    expect(replies).toEqual(["error: Usage: /kick <nick> [reason]"]);
  });

  test("a line the Session will not send (it throws) is refused", () => {
    const { sent, commands } = setup();
    expect(commands.run("raw PRIVMSG #rust :a\nQUIT")).toBe("refused");
    expect(sent).toEqual([]);
  });

  test("/join of only refused channels is refused; with one that goes out, it is not", () => {
    const { sent, commands } = setup();
    expect(commands.run("join #bad")).toBe("refused");
    expect(commands.run("join #go,#bad")).toBeUndefined();
    expect(sent).toEqual(["JOIN #go"]);
  });

  test("an error after the command changed something is not a refusal: /ignore -server offline", () => {
    const { link, replies, commands } = setup();
    link.up = false;
    expect(commands.run("ignore bob -server")).toBeUndefined();
    expect(replies.at(-1)).toStartWith("error: ");
  });
});

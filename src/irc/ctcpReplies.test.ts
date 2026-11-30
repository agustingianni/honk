import { afterEach, describe, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { fakeClock } from "../fakeClock.ts";
import { VERSION } from "../version.ts";
import { ctcpReply, CtcpReplies, type CtcpRepliesHost } from "./ctcpReplies.ts";
import { IrcManager } from "./manager.ts";
import { nameKey } from "./names.ts";
import { parseCtcp, type Snapshot } from "./protocol/index.ts";

/** The state of an event on a server where your nick is goose. */
const CTX: Snapshot = {
  nick: "goose",
  casemapping: "rfc1459",
  network: undefined,
  isBouncer: false,
  fold: (name) => nameKey(name, "rfc1459"),
};

/**
 * CtcpReplies on a fake clock. `ask` sends it a PRIVMSG; `sent` holds each NOTICE as
 * "nick text". A `notice` given here replaces the one that records.
 */
function setup(notice?: CtcpRepliesHost["notice"]) {
  const sent: string[] = [];
  const clock = fakeClock(1_000_000);
  const replies = new CtcpReplies(
    { notice: notice ?? ((_id, nick, text) => sent.push(`${nick} ${text}`) > 0) },
    clock,
  );
  const ask = (from: string, o: { text?: string; target?: string; serverId?: string } = {}) => {
    const text = o.text ?? "\x01VERSION\x01";
    const ctcp = parseCtcp(text);
    const v = { type: "privmsg" as const, from, target: o.target ?? "goose", text, ...(ctcp ? { ctcp } : {}) };
    replies.privmsg(o.serverId ?? "lab", v, CTX);
  };
  /** Who got a reply, in order. */
  const senders = () => sent.map((s) => s.split(" ")[0]);
  return { sent, senders, clock, ask };
}

describe("ctcpReply", () => {
  test("VERSION gives only the version and the website", () => {
    expect(ctcpReply({ command: "VERSION", text: "" })).toBe(
      `VERSION honk ${VERSION} - https://agustingianni.github.io/honk/`,
    );
  });

  test("CLIENTINFO lists the queries honk understands", () => {
    expect(ctcpReply({ command: "CLIENTINFO", text: "" })).toBe("CLIENTINFO ACTION CLIENTINFO VERSION");
  });

  test("TIME, PING, USERINFO, SOURCE and ACTION get no answer", () => {
    for (const command of ["TIME", "PING", "USERINFO", "SOURCE", "ACTION", "DCC", "TOSTRING"]) {
      expect(ctcpReply({ command, text: "x" })).toBeUndefined();
    }
  });
});

describe("CtcpReplies", () => {
  test("answers VERSION and CLIENTINFO sent to you, with a NOTICE to the sender", () => {
    const { sent, clock, ask } = setup();
    ask("alice");
    clock.advance(2000);
    ask("bob", { target: "GOOSE", text: "\x01clientinfo\x01" });
    expect(sent).toEqual([
      `alice \x01VERSION honk ${VERSION} - https://agustingianni.github.io/honk/\x01`,
      "bob \x01CLIENTINFO ACTION CLIENTINFO VERSION\x01",
    ]);
  });

  test("does not answer a query to a channel, to its ops, from yourself, or from a server", () => {
    const { sent, ask } = setup();
    ask("alice", { target: "#rust" });
    ask("alice", { target: "@#rust" });
    ask("Goose");
    ask("irc.example.org");
    expect(sent).toEqual([]);
  });

  test("does not answer TIME, PING, or a plain message", () => {
    const { sent, ask } = setup();
    ask("alice", { text: "\x01TIME\x01" });
    ask("alice", { text: "\x01PING 123\x01" });
    ask("alice", { text: "VERSION" });
    expect(sent).toEqual([]);
  });

  test("answers at most one query per server every 2 seconds", () => {
    const { senders, clock, ask } = setup();
    for (let i = 0; i < 10; i++) ask(`n${i}`);
    ask("alice", { serverId: "other" });
    expect(senders()).toEqual(["n0", "alice"]);

    clock.advance(1999);
    ask("bob");
    clock.advance(1);
    ask("carol");
    expect(senders()).toEqual(["n0", "alice", "carol"]);
  });

  test("a query that could not be sent does not start the wait", () => {
    let registered = false;
    const sent: string[] = [];
    const { ask } = setup((_id, nick) => registered && sent.push(nick) > 0);
    ask("alice");
    registered = true;
    ask("bob");
    expect(sent).toEqual(["bob"]);
  });
});

describe("CTCP replies over a connection", () => {
  let irc: FakeIrcd | undefined;
  let m: IrcManager | undefined;

  afterEach(async () => {
    m?.disconnectAll();
    await irc?.stop();
    irc = undefined;
    m = undefined;
  });

  async function connect(ctcpReplies?: boolean) {
    irc = await FakeIrcd.start({});
    const manager = new IrcManager({ ctcpReplies });
    m = manager;
    manager.addServer({
      id: "net",
      name: "net",
      host: "127.0.0.1",
      port: irc.port,
      tls: false,
      nick: "goose",
      channels: [],
      autoConnect: false,
    });
    await manager.connectServer("net");
    await until(() => irc!.clientList().some((c) => c.registered));
    const server = () => manager.getSnapshot().servers.find((s) => s.id === "net")!;
    return { fake: irc, server };
  }

  test("honk answers VERSION with a NOTICE, and shows nothing", async () => {
    const { fake, server } = await connect();
    const reply = fake.waitFor((l) => l.command === "NOTICE");
    fake.say("alice", "goose", "", { ctcp: "VERSION" });
    const line = await reply;
    expect(line.params[0]).toBe("alice");
    expect(line.params[1]).toStartWith("\x01VERSION honk ");
    expect(Object.keys(server().buffers)).not.toContain("alice");
    expect((server().buffers["*status"]?.messages ?? []).some((x) => x.text.includes("VERSION"))).toBe(false);
  });

  test("with \"ctcpReplies\": false, honk sends nothing", async () => {
    const { fake } = await connect(false);
    const reply = fake.waitFor((l) => l.command === "NOTICE", 300);
    fake.say("alice", "goose", "", { ctcp: "VERSION" });
    expect(await reply.then(() => "sent", () => "nothing")).toBe("nothing");
  });
});

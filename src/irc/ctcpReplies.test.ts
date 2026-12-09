import { afterEach, describe, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { fakeClock } from "../fakeClock.ts";
import { VERSION } from "../version.ts";
import type { CtcpTime } from "../types.ts";
import { ctcpReply, CtcpReplies, type CtcpRepliesHost, isoTime } from "./ctcpReplies.ts";
import { IrcManager } from "./manager.ts";
import { nameKey } from "./protocol/casemapping.ts";
import { parseCtcp, type Snapshot } from "./protocol/index.ts";
import { findBuffer } from "./buffers.ts";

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
function setup(notice?: CtcpRepliesHost["notice"], time?: CtcpTime) {
  const sent: string[] = [];
  // 2026-12-01 14:03:22.500 UTC.
  const clock = fakeClock(Date.UTC(2026, 11, 1, 14, 3, 22, 500));
  const replies = new CtcpReplies(
    { notice: notice ?? ((_id, nick, text) => sent.push(`${nick} ${text}`) > 0), time: () => time },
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
    expect(ctcpReply({ command: "CLIENTINFO", text: "" })).toBe("CLIENTINFO ACTION CLIENTINFO PING TIME VERSION");
  });

  test("PING sends back the same text, but not one too long for a line, or with a \\x01 inside", () => {
    expect(ctcpReply({ command: "PING", text: "1733061802123" })).toBe("PING 1733061802123");
    expect(ctcpReply({ command: "PING", text: "a b  c" })).toBe("PING a b  c");
    expect(ctcpReply({ command: "PING", text: "" })).toBe("PING");
    expect(ctcpReply({ command: "PING", text: "x".repeat(300) })).toBe(`PING ${"x".repeat(300)}`);
    expect(ctcpReply({ command: "PING", text: "x".repeat(301) })).toBeUndefined();
    expect(ctcpReply({ command: "PING", text: "x\x01VERSION" })).toBeUndefined();
  });

  test("TIME gives the time in UTC, or the local time with its offset with \"ctcpTime\": \"local\"", () => {
    const now = Date.UTC(2026, 11, 1, 14, 3, 22, 999);
    expect(ctcpReply({ command: "TIME", text: "" }, { now })).toBe("TIME 2026-12-01T14:03:22Z");
    expect(ctcpReply({ command: "TIME", text: "" }, { now, time: "utc" })).toBe("TIME 2026-12-01T14:03:22Z");
    expect(ctcpReply({ command: "TIME", text: "" }, { now, time: "local" })).toBe(
      `TIME ${isoTime(now, -new Date(now).getTimezoneOffset())}`,
    );
  });

  test("isoTime writes the offset east of UTC as +hh:mm, west as -hh:mm", () => {
    const now = Date.UTC(2026, 11, 1, 14, 3, 22);
    expect(isoTime(now)).toBe("2026-12-01T14:03:22Z");
    expect(isoTime(now, 0)).toBe("2026-12-01T14:03:22+00:00");
    expect(isoTime(now, 60)).toBe("2026-12-01T15:03:22+01:00");
    expect(isoTime(now, -330)).toBe("2026-12-01T08:33:22-05:30");
    expect(isoTime(now, 600)).toBe("2026-12-02T00:03:22+10:00");
  });

  test("USERINFO, SOURCE, ACTION and the others get no answer", () => {
    for (const command of ["USERINFO", "SOURCE", "ACTION", "DCC", "TOSTRING", "FINGER"]) {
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
      "bob \x01CLIENTINFO ACTION CLIENTINFO PING TIME VERSION\x01",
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

  test("answers PING with the same text, and a second query within the limit gets nothing", () => {
    const { sent, clock, ask } = setup();
    ask("alice", { text: "\x01PING 1733061802123\x01" });
    ask("bob", { text: "\x01PING 1\x01" });
    clock.advance(2000);
    ask("bob", { text: "\x01PING 2\x01" });
    expect(sent).toEqual(["alice \x01PING 1733061802123\x01", "bob \x01PING 2\x01"]);
  });

  test("answers TIME in UTC, or in local time with \"ctcpTime\": \"local\"", () => {
    const utc = setup();
    utc.ask("alice", { text: "\x01TIME\x01" });
    expect(utc.sent).toEqual(["alice \x01TIME 2026-12-01T14:03:22Z\x01"]);
    const local = setup(undefined, "local");
    local.ask("alice", { text: "\x01TIME\x01" });
    expect(local.sent[0]).toMatch(/^alice \x01TIME 2026-12-0[12]T\d\d:\d\d:22[+-]\d\d:\d\d\x01$/);
  });

  test("does not answer USERINFO or a plain message", () => {
    const { sent, ask } = setup();
    ask("alice", { text: "\x01USERINFO\x01" });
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
    const manager = new IrcManager({ settings: { ctcpReplies } });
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
    expect((findBuffer(server(), "*status")?.messages ?? []).some((x) => x.text.includes("VERSION"))).toBe(false);
  });

  test("honk answers PING with the same text", async () => {
    const { fake } = await connect();
    const reply = fake.waitFor((l) => l.command === "NOTICE");
    fake.say("alice", "goose", "1733061802123", { ctcp: "PING" });
    expect((await reply).params).toEqual(["alice", "\x01PING 1733061802123\x01"]);
  });

  test("with \"ctcpReplies\": false, honk sends nothing, not even to PING", async () => {
    const { fake } = await connect(false);
    fake.say("alice", "goose", "", { ctcp: "VERSION" });
    fake.say("bob", "goose", "1", { ctcp: "PING" });
    await fake.synced();
    expect(fake.received.filter((l) => l.command === "NOTICE")).toEqual([]);
  });
});

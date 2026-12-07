import { describe, expect, test } from "bun:test";
import { createHash, createHmac, pbkdf2Sync } from "node:crypto";
import { until } from "../../../dev/fakeircd/testing.ts";
import { fakeClock } from "../../fakeClock.ts";
import { TLS_HANDSHAKE_TIMEOUT } from "./certErrors.ts";
import type { ProtocolEvent } from "./events.ts";
import { fakeServer, flush, type FakeServer } from "./fakeServer.ts";
import { InvalidLineError } from "./message.ts";
import { DisconnectedError } from "./requests.ts";
import { nameKey } from "./casemapping.ts";
import { DEFAULT_CAPS, ReadBurst, Session, type SessionOptions, type Trace } from "./session.ts";
import { memoryStsStore } from "./sts.ts";

function setup(o: Partial<SessionOptions> = {}) {
  const clock = fakeClock(1_000_000);
  const srv = fakeServer();
  const events: ProtocolEvent[] = [];
  const bugs: unknown[] = [];
  const s = new Session({
    host: "irc.test",
    port: 6667,
    tls: false,
    nick: "goose",
    clock,
    transport: srv.transport,
    random: () => 0.5,
    onBug: (e) => bugs.push(e),
    // "irc.test" without TLS: most tests here send a password and test something else.
    allowPlaintextPassword: true,
    ...o,
  });
  s.subscribe((ev) => events.push(ev));
  const states = () => events.flatMap((e) => (e.kind === "state" ? [e.state.kind] : []));
  const kinds = (...want: ProtocolEvent["kind"][]) => events.filter((e) => want.includes(e.kind));
  /** Moves the clock in small steps, so the read loop keeps up. */
  const advance = async (ms: number, step = 1000) => {
    for (let t = 0; t < ms; t += step) {
      clock.advance(Math.min(step, ms - t));
      await flush();
    }
  };
  const welcome = async (extra: string[] = [], caps = "batch server-time labeled-response") => {
    srv.send(`:s CAP * LS :${caps}`);
    srv.send(`:s CAP * ACK :${caps}`);
    srv.send(":s 001 goose :Welcome");
    for (const l of extra) srv.send(l);
    srv.send(":s 376 goose :End of MOTD");
    await flush();
  };
  const start = async () => {
    s.connect();
    await flush();
  };
  return { clock, srv, s, events, states, kinds, bugs, advance, welcome, start };
}

/** The server's WHOIS reply that shows NickServ as a network service (the NickServ method waits for it). */
function nickservIsService(srv: FakeServer): void {
  srv.send(":s 313 goose NickServ :is a Network Service");
  srv.send(":s 318 goose NickServ :End of /WHOIS list.");
}

/** Why the NickServ method kept the password, if it did. */
function skipReason(events: ProtocolEvent[]): string | undefined {
  const e = events.find((x) => x.kind === "identify-skipped");
  return e?.kind === "identify-skipped" ? e.why : undefined;
}

/** The "message" events for one command, as "COMMAND param0 replayed=..." */
function messages(events: ProtocolEvent[], command: string): string[] {
  return events.flatMap((e) =>
    e.kind === "message" && e.line.msg.command === command
      ? [`${command} ${e.line.msg.params[0] ?? ""} replayed=${e.replayed}`]
      : [],
  );
}

describe("Session", () => {
  test("registers; PING is answered; ISUPPORT is applied", async () => {
    const { s, srv, welcome, start } = setup();
    await start();
    expect(srv.written.slice(0, 3)).toEqual(["CAP LS 302", "NICK goose", "USER goose 0 * goose"]);
    await welcome([":s 005 goose NETWORK=Lab CHATHISTORY=100 :are supported"]);
    srv.send("PING :abc");
    await flush();
    expect(s.state.kind).toBe("registered");
    expect(srv.written.at(-1)).toBe("PONG abc");
    expect(s.isupport.get("NETWORK")).toBe("Lab");
    expect(s.caps.has("labeled-response")).toBe(true);
  });

  test("silence: PING at 60 s, dead at 90 s, then a reconnect after the backoff", async () => {
    const { srv, s, welcome, advance, states, start } = setup();
    await start();
    await welcome();
    await advance(59_000);
    expect(srv.written.some((l) => l.startsWith("PING :honk-live-"))).toBe(false);
    await advance(6_000);
    expect(srv.written.filter((l) => l.startsWith("PING :honk-live-")).length).toBe(1);
    await advance(30_000);
    expect(states()).toContain("waiting");
    await advance(3_000);
    expect(srv.targets.length).toBe(2);
    expect(s.state.kind).toBe("registering");
  });

  test("lag: a PING every 30 s while registered; its PONG 400 ms later sets the lag to 400", async () => {
    const { srv, welcome, advance, clock, kinds, start } = setup();
    await start();
    await welcome();
    await advance(30_000);
    expect(srv.written.filter((l) => l.startsWith("PING :honk-lag-"))).toEqual(["PING :honk-lag-1"]);
    expect(kinds("lag").at(-1)).toMatchObject({ ms: undefined, waitingSince: clock.now() });
    clock.advance(400);
    srv.send(":s PONG s :honk-lag-1");
    await flush();
    expect(kinds("lag").at(-1)).toMatchObject({ ms: 400, waitingSince: undefined });
  });

  test("lag: an unanswered probe sends no second one, and the link still dies at 90 s, not sooner", async () => {
    const { srv, s, welcome, advance, states, start } = setup();
    await start();
    await welcome();
    await advance(89_000);
    expect(s.state.kind).toBe("registered");
    expect(srv.written.filter((l) => l.startsWith("PING :honk-lag-"))).toEqual(["PING :honk-lag-1"]);
    await advance(6_000);
    expect(states()).toContain("waiting");
  });

  test("lag: after a PONG, the next probe goes 30 s after the last one", async () => {
    const { srv, welcome, advance, start } = setup();
    await start();
    await welcome();
    await advance(30_000);
    srv.send(":s PONG s :honk-lag-1");
    await advance(25_000);
    expect(srv.written.filter((l) => l.startsWith("PING :honk-lag-")).length).toBe(1);
    await advance(5_000);
    expect(srv.written.filter((l) => l.startsWith("PING :honk-lag-"))).toEqual(["PING :honk-lag-1", "PING :honk-lag-2"]);
  });

  test("lag: a probe with no PONG for 30 s while other lines come is given up, and the next one goes", async () => {
    const { srv, s, welcome, advance, kinds, start } = setup();
    await start();
    await welcome();
    await advance(30_000);
    for (let t = 0; t < 6; t++) {
      srv.send(":s NOTICE goose :still here");
      await advance(5_000);
    }
    expect(s.state.kind).toBe("registered");
    expect(kinds("lag").at(-1)).toMatchObject({ ms: undefined, waitingSince: undefined });
    await advance(30_000);
    expect(srv.written.filter((l) => l.startsWith("PING :honk-lag-")).at(-1)).toBe("PING :honk-lag-2");
  });

  test("any line answers our PING", async () => {
    const { s, srv, welcome, advance, start } = setup();
    await start();
    await welcome();
    await advance(65_000);
    srv.send(":s NOTICE goose :still here");
    await advance(40_000);
    expect(s.state.kind).toBe("registered");
  });

  test("fatal: a 465 stops with no retry and no timers left", async () => {
    const { s, srv, advance, clock, start } = setup();
    await start();
    srv.send(":s 465 * :You are banned");
    srv.send("ERROR :Closing Link: (K-Lined)");
    srv.close();
    await advance(120_000);
    expect(s.state).toMatchObject({ kind: "stopped", fatal: { code: "banned" } });
    expect(srv.targets.length).toBe(1);
    expect(clock.active()).toBe(0);
  });

  test("a 465 after 001 is fatal too (Solanum's ERROR then says only 'Connection closed')", async () => {
    const { s, srv, welcome, start, events } = setup();
    await start();
    await welcome();
    srv.send(":s 465 goose :You are banned from this server- Temporary K-line 5 min.");
    srv.send("ERROR :Closing Link: 172.18.0.8 (Connection closed)");
    await flush();
    expect(s.state).toMatchObject({ kind: "stopped", fatal: { code: "banned" } });
    // The manager got the 465 line before the state changed.
    const at465 = events.findIndex((e) => e.kind === "message" && e.line.msg.command === "465");
    const atStop = events.findIndex((e) => e.kind === "state" && e.state.kind === "stopped");
    expect(at465).toBeGreaterThan(-1);
    expect(at465).toBeLessThan(atStop);
  });

  test("an ERROR with a ban text is fatal (#181); other ERRORs retry", async () => {
    const a = setup();
    await a.start();
    await a.welcome();
    a.srv.send("ERROR :You have been banned from this server (spam)");
    await flush();
    expect(a.s.state.kind).toBe("stopped");
    const b = setup();
    await b.start();
    await b.welcome();
    b.srv.send("ERROR :Closing Link: (Server shutting down)");
    await flush();
    expect(b.s.state.kind).toBe("waiting");
  });

  describe("a password without TLS (#153)", () => {
    const plain = { allowPlaintextPassword: false } as const;
    const PUBLIC = "203.0.113.5";
    const registering = (events: ProtocolEvent[]) =>
      events.find((e) => e.kind === "state" && e.state.kind === "registering");
    /** A password, no flag, a public address: honk holds the password back. */
    const held = async () => {
      const t = setup({ ...plain, host: "irc.example.org", password: "hunter2" });
      t.srv.peer = PUBLIC;
      await t.start();
      return t;
    };

    test.each([
      ["SASL PLAIN", { password: "hunter2" }],
      ["a server password", { serverPassword: "hunter2" }],
      ["NickServ", { password: "hunter2", authMethod: "NickServ" }],
    ] as const)("%s to a public address with no STS: stopped after CAP LS alone, with no retry", async (_, o) => {
      const { s, srv, start, states } = setup({ ...plain, host: "irc.example.org", ...o });
      srv.peer = PUBLIC;
      await start();
      expect(srv.written).toEqual(["CAP LS 302"]);
      srv.send(":s CAP * LS :batch sasl");
      await flush();
      expect(s.state).toMatchObject({ kind: "stopped", fatal: { code: "plaintext-password", address: PUBLIC } });
      expect(srv.written).toEqual(["CAP LS 302"]);
      expect(srv.open).toBe(false);
      expect(states()).toEqual(["connecting", "registering", "stopped"]);
    });

    test("a public address that offers STS: honk moves to TLS, and the password goes out only there", async () => {
      const { s, srv, clock } = await held();
      srv.send(":s CAP * LS :sts=port=6697,duration=300 sasl");
      await flush();
      expect(srv.written).toEqual(["CAP LS 302"]);
      clock.advance(0);
      await flush();
      expect(srv.targets.map((t) => [t.port, t.tls])).toEqual([
        [6667, false],
        [6697, true],
      ]);
      expect(s.state.kind).not.toBe("stopped");
    });

    // ircd 2.11 ignores CAP from an unregistered client: no 421, no 451, only its notice.
    const NOTICE = ":irc2.lab 020 * :Please wait while we process your connection.";
    type Advance = (ms: number) => Promise<void>;

    // Only a server's answer that it has no STS stops. A blip, a slow server or an ERROR
    // retries like any connection: each retry sends CAP LS alone, so nothing leaks.
    test.each([
      ["the server closes the link", async (srv: FakeServer) => srv.close()],
      ["an ERROR", async (srv: FakeServer) => srv.send("ERROR :Closing Link: (Too many connections from your IP)")],
      ["a busy server's notice, then no welcome in 60 s", async (srv: FakeServer, advance: Advance) => {
        srv.send(NOTICE);
        await advance(61_000);
      }],
    ] as const)("%s before CAP LS ends: retried, and the retry finds STS", async (_, end) => {
      const { s, srv, advance, clock } = await held();
      await end(srv, advance);
      await flush();
      expect(s.state.kind).toBe("waiting");
      await advance(5_000);
      expect(srv.targets.length).toBe(2);
      srv.send(":s CAP * LS :sts=port=6697");
      await flush();
      // Both plain links got CAP LS alone.
      expect(srv.written).toEqual(["CAP LS 302", "CAP LS 302"]);
      clock.advance(0);
      await flush();
      expect(srv.targets.map((t) => [t.port, t.tls])).toEqual([
        [6667, false],
        [6667, false],
        [6697, true],
      ]);
    });

    test("a silent server: no reply in 10 s is not a stop; the usual 60 s for the welcome applies", async () => {
      const { s, advance } = await held();
      await advance(30_000);
      expect(s.state.kind).toBe("registering");
      await advance(31_000);
      expect(s.state.kind).toBe("waiting");
    });

    test("a server without CAP: two attempts with lines but no CAP reply stop honk", async () => {
      const { s, srv, advance } = await held();
      srv.send(NOTICE);
      await advance(61_000);
      expect(s.state.kind).toBe("waiting");
      await advance(5_000);
      expect(srv.targets.length).toBe(2);
      srv.send(NOTICE);
      await advance(61_000);
      expect(s.state).toMatchObject({ kind: "stopped", fatal: { code: "plaintext-password", address: PUBLIC, noCap: true } });
      await advance(120_000);
      expect(srv.targets.length).toBe(2);
      expect(srv.written).toEqual(["CAP LS 302", "CAP LS 302"]);
    });

    test("a server password to a private address: PASS waits for CAP LS, and goes out once it has no sts (#514)", async () => {
      const { s, srv, start } = setup({ serverPassword: "hunter2", allowPlaintextPassword: false });
      srv.peer = "192.168.1.10";
      await start();
      expect(srv.written).toEqual(["CAP LS 302"]);
      srv.send(":s CAP * LS :batch");
      await flush();
      expect(srv.written).toEqual(["CAP LS 302", "PASS hunter2", "NICK goose", "USER goose 0 * goose", "CAP REQ :batch"]);
      expect(s.state.kind).toBe("registering");
    });

    test("a server password to a private address and a server without CAP: the next attempt sends PASS at once (#514)", async () => {
      const { s, srv, advance } = setup({ serverPassword: "hunter2", allowPlaintextPassword: false });
      srv.peer = "192.168.1.10";
      s.connect();
      await flush();
      srv.send(NOTICE);
      await advance(61_000);
      expect(s.state.kind).toBe("waiting");
      await advance(5_000);
      expect(srv.targets.length).toBe(2);
      expect(srv.written).toEqual(["CAP LS 302", "CAP LS 302", "PASS hunter2", "NICK goose", "USER goose 0 * goose"]);
      srv.send(NOTICE);
      srv.send(":s 001 goose :Welcome");
      await flush();
      expect(s.state.kind).toBe("registered");
    });

    test("a held link that ignores CAP after a link that was not held: retried, not stopped (#514)", async () => {
      const { s, srv, advance, states } = setup({ serverPassword: "hunter2", allowPlaintextPassword: false });
      srv.peer = "192.168.1.10";
      s.connect();
      await flush();
      srv.send(NOTICE);
      await advance(61_000);
      srv.peer = PUBLIC;
      await advance(5_000);
      expect(srv.targets.length).toBe(2);
      srv.send(NOTICE);
      await advance(61_000);
      expect(states()).toEqual(["connecting", "registering", "waiting", "connecting", "registering", "waiting", "connecting", "registering"]);
      expect(s.state.kind).not.toBe("stopped");
    });

    test("a server without CAP that closes the link before 60 s stops honk too", async () => {
      const { s, srv, advance } = await held();
      const PING_TIMEOUT = "ERROR :Closing Link: [unknown@192.0.2.1] (Ping timeout)";
      srv.send(NOTICE);
      await advance(30_000);
      srv.send(PING_TIMEOUT);
      await advance(5_000);
      expect(srv.targets.length).toBe(2);
      srv.send(NOTICE);
      await advance(30_000);
      srv.send(PING_TIMEOUT);
      await flush();
      expect(s.state).toMatchObject({ kind: "stopped", fatal: { code: "plaintext-password" } });
    });

    test.each([
      ["a bare ERROR after 30 s", async (srv: FakeServer, advance: Advance) => {
        await advance(30_000);
        srv.send("ERROR :Closing Link: (Too many connections from your IP)");
      }],
      ["a notice, then a close after 5 s", async (srv: FakeServer, advance: Advance) => {
        srv.send(NOTICE);
        await advance(5_000);
        srv.close();
      }],
    ] as const)("%s, twice in a row, is not ignoring CAP: retried", async (_, end) => {
      const { s, srv, advance } = await held();
      await end(srv, advance);
      await advance(10_000);
      await end(srv, advance);
      await flush();
      expect(s.state.kind).toBe("waiting");
      expect(srv.targets.length).toBe(2);
    });

    test("a CAP LS that started but did not end, or a bare ERROR, is not ignoring CAP: retried", async () => {
      const { s, srv, advance } = await held();
      srv.send(":s CAP * LS * :batch");
      await advance(66_000);
      srv.send("ERROR :Closing Link: (Too many connections from your IP)");
      await flush();
      await advance(10_000);
      srv.send(":s CAP * LS * :batch");
      await advance(61_000);
      expect(s.state.kind).toBe("waiting");
      expect(srv.targets.length).toBe(3);
    });

    test("/connect starts the count over", async () => {
      const { s, srv, advance } = await held();
      srv.send(NOTICE);
      await advance(61_000);
      s.connect();
      await flush();
      srv.send(NOTICE);
      await advance(61_000);
      expect(s.state.kind).toBe("waiting");
    });

    test("a ban during the hold stays a ban", async () => {
      const { s, srv } = await held();
      srv.send("ERROR :Closing Link: You are banned from this server (K-lined)");
      await flush();
      expect(s.state).toMatchObject({ kind: "stopped", fatal: { code: "banned" } });
    });

    test("/connect forgets an upgrade a CAP LS gave this Session, so a bad sts port can't stick", async () => {
      const { s, srv, clock } = await held();
      srv.send(":s CAP * LS :sts=port=1");
      await flush();
      clock.advance(0);
      await flush();
      expect(srv.targets.at(-1)).toMatchObject({ port: 1, tls: true });
      s.connect();
      await flush();
      expect(srv.targets.at(-1)).toMatchObject({ port: 6667, tls: false });
      expect(srv.written.at(-1)).toBe("CAP LS 302");
    });

    test("with allowPlaintextPassword, it logs in and says so first", async () => {
      const { s, srv, start, events } = setup({ host: "irc.example.org", password: "hunter2" });
      srv.peer = PUBLIC;
      await start();
      expect(srv.written[0]).toBe("CAP LS 302");
      expect(registering(events)).toMatchObject({ state: { plaintextPassword: true } });
      expect(s.state.kind).not.toBe("stopped");
    });

    test.each([
      ["100.70.1.2", "the carrier-grade NAT range, which an ISP shares between customers"],
      ["::ffff:100.70.1.2", "the carrier-grade NAT range, written as IPv6"],
      ["198.51.100.7", "a public address, whatever this machine's interfaces are"],
      ["2a02:1:2:3::5", "a global IPv6 address, even on a home network"],
    ])(
      "to %s (%s), it does not log in",
      async (peer, _why) => {
        const { s, srv, start } = setup({ ...plain, host: "bouncer.example", password: "hunter2" });
        srv.peer = peer;
        await start();
        srv.send(":s CAP * LS :batch");
        await flush();
        expect(s.state).toMatchObject({ kind: "stopped", fatal: { code: "plaintext-password", address: peer } });
      },
    );

    test.each(["192.168.86.253", "::ffff:192.168.86.253"])(
      "to a home LAN (%s), by any name, the password goes out with no flag and no warning",
      async (peer) => {
        const { s, srv, start, events } = setup({ ...plain, host: "bouncer.lan", password: "hunter2" });
        srv.peer = peer;
        await start();
        expect(srv.written[0]).toBe("CAP LS 302");
        expect(registering(events)).toMatchObject({ state: { plaintextPassword: false } });
        expect(s.state.kind).not.toBe("stopped");
      },
    );

    test("a peer address the socket could not tell counts as public", async () => {
      const { s, srv, start } = setup({ ...plain, host: "127.0.0.1", password: "hunter2" });
      srv.peer = "";
      await start();
      srv.send(":s CAP * LS :batch");
      await flush();
      expect(s.state).toMatchObject({ kind: "stopped", fatal: { code: "plaintext-password" } });
    });

    test("SASL EXTERNAL, or no password: it connects to a public address", async () => {
      for (const o of [{ authMethod: "saslExternal" }, {}] as const) {
        const { s, srv, start } = setup({ ...plain, host: "irc.example.org", ...o });
        srv.peer = PUBLIC;
        await start();
        expect(srv.written[0]).toBe("CAP LS 302");
        expect(s.state.kind).not.toBe("stopped");
      }
    });
  });

  test("a password and no sasl cap: stopped with sasl-unavailable, no reconnect (#151)", async () => {
    const { s, srv, advance, start } = setup({ password: "pw" });
    await start();
    srv.send(":s CAP * LS :batch server-time");
    await advance(120_000);
    expect(s.state).toMatchObject({ kind: "stopped", fatal: { code: "sasl-unavailable" } });
    expect(srv.targets.length).toBe(1);
  });

  test("STS on a plain link: reconnect with TLS on its port at once; the policy comes from TLS", async () => {
    const sts = memoryStsStore();
    const { srv, clock, start } = setup({ sts });
    await start();
    srv.send(":s CAP * LS :sts=port=6697,duration=300 batch");
    await flush();
    clock.advance(0);
    await flush();
    expect(srv.targets.map((t) => [t.port, t.tls])).toEqual([
      [6667, false],
      [6697, true],
    ]);
    srv.send(":s CAP * LS :sts=duration=300 batch");
    await flush();
    expect(sts.get("irc.test", clock.now())?.port).toBe(6697);
  });

  test("the servername goes into each target, the STS upgrade's too (#489)", async () => {
    const { srv, clock, start } = setup({ sts: memoryStsStore(), servername: "irc.example.org" });
    await start();
    srv.send(":s CAP * LS :sts=port=6697,duration=300");
    await flush();
    clock.advance(0);
    await flush();
    expect(srv.targets.map((t) => [t.tls, t.servername])).toEqual([
      [false, "irc.example.org"],
      [true, "irc.example.org"],
    ]);
  });

  test("with a servername, the far server's STS policy is not kept for the local host (#489)", async () => {
    // As behind "ssh -L" to localhost: the policy is Libera's, and would move every server on localhost to TLS.
    const sts = memoryStsStore();
    const { srv, clock, start } = setup({ sts, tls: true, port: 6697, host: "localhost", servername: "irc.libera.chat" });
    await start();
    srv.send(":s CAP * LS :sts=duration=300");
    await flush();
    expect(sts.get("localhost", clock.now())).toBeUndefined();
  });

  test("STS: a link that outlives the policy's duration moves its expiry to duration after the close", async () => {
    const sts = memoryStsStore();
    const { srv, clock, start, advance } = setup({ sts, tls: true, port: 6697, timeouts: { register: 400_000 } });
    await start();
    srv.send(":s CAP * LS :sts=duration=300 batch");
    await flush();
    // No welcome: the link ends at 400 s, after the 300 s the server gave.
    await advance(400_000, 5_000);
    expect(srv.targets.length).toBeGreaterThan(0);
    expect(sts.get("irc.test", 1_000_000 + 650_000)?.port).toBe(6697);
    expect(sts.get("irc.test", 1_000_000 + 750_000)).toBeUndefined();
  });

  test("STS: a long TLS session keeps its policy fresh, so a crash can't leave it expired", async () => {
    const sts = memoryStsStore();
    const { srv, clock, start, welcome } = setup({ sts, tls: true, port: 6697 });
    await start();
    await welcome([], "sts=duration=600 batch");
    // Two hours of chat, and no close: only the refresh while connected moves the expiry.
    for (let t = 0; t < 2 * 3_600_000; t += 30_000) {
      srv.send(":alice!a@h PRIVMSG goose :still here");
      clock.advance(30_000);
      await flush();
    }
    expect(sts.get("irc.test", clock.now())?.port).toBe(6697);
  });

  test("STS: a tiny duration can't make honk write the file every few seconds", async () => {
    const writes: number[] = [];
    const mem = memoryStsStore();
    const sts = { get: mem.get, set: (h: string, p: Parameters<typeof mem.set>[1]) => (writes.push(clock.now()), mem.set(h, p)) };
    const { srv, clock, start, welcome } = setup({ sts, tls: true, port: 6697 });
    await start();
    await welcome([], "sts=duration=1 batch");
    for (let t = 0; t < 10 * 60_000; t += 5_000) {
      srv.send(":alice!a@h PRIVMSG goose :still here");
      clock.advance(5_000);
      await flush();
    }
    // Ten minutes: the first write, then at most one a minute.
    expect(writes.length).toBeLessThanOrEqual(11);
  });

  test("STS: a server repeating CAP NEW sts can't make honk write the file for each line", async () => {
    const writes: number[] = [];
    const mem = memoryStsStore();
    const sts = { get: mem.get, set: (h: string, p: Parameters<typeof mem.set>[1]) => (writes.push(1), mem.set(h, p)) };
    const { srv, start, welcome } = setup({ sts, tls: true, port: 6697 });
    await start();
    await welcome([], "sts=duration=300 batch");
    for (let i = 0; i < 200; i++) srv.send(":s CAP goose NEW :sts=duration=300");
    await flush();
    expect(writes.length).toBe(1);
    // A changed value is written at once.
    srv.send(":s CAP goose NEW :sts=duration=0");
    await flush();
    expect(writes.length).toBe(2);
  });

  test("STS: CAP NEW on a TLS link updates the policy, and duration=0 removes it", async () => {
    const sts = memoryStsStore();
    const { srv, clock, start, welcome } = setup({ sts, tls: true, port: 6697 });
    await start();
    await welcome();
    srv.send(":s CAP goose NEW :sts=duration=600");
    await flush();
    expect(sts.get("irc.test", clock.now())?.duration).toBe(600);
    srv.send(":s CAP goose NEW :sts=duration=0");
    await flush();
    expect(sts.get("irc.test", clock.now())).toBeUndefined();
  });

  test("STS: CAP NEW on a plain link moves to TLS on its port", async () => {
    const { srv, clock, start, welcome } = setup();
    await start();
    await welcome();
    srv.send(":s CAP goose NEW :sts=port=6697,duration=300");
    await flush();
    clock.advance(0);
    await flush();
    expect(srv.targets.map((t) => [t.port, t.tls])).toEqual([
      [6667, false],
      [6697, true],
    ]);
  });

  test("ergo offers znc.in/playback but is not a Bouncer", async () => {
    const { s, srv, welcome, start } = setup();
    await start();
    srv.send(":ergo CAP * LS :batch znc.in/playback znc.in/self-message");
    await welcome();
    expect(s.isBouncer).toBe(false);
    expect(s.bouncer).toBeUndefined();
  });

  test("names the Bouncer: soju by its cap or BOUNCER_NETID, ZNC by its old caps", async () => {
    const soju = setup();
    await soju.start();
    soju.srv.send(":soju.lab CAP * LS :batch soju.im/bouncer-networks");
    await soju.welcome();
    expect(soju.s.bouncer).toBe("soju");

    const netid = setup();
    await netid.start();
    await netid.welcome();
    expect(netid.s.bouncer).toBeUndefined();
    netid.srv.send(":soju.lab 005 goose BOUNCER_NETID=1 :are supported");
    await flush();
    expect(netid.s.bouncer).toBe("soju");

    const znc = setup();
    await znc.start();
    znc.srv.send(":irc.znc.in CAP * LS :batch znc.in/batch znc.in/playback");
    await znc.welcome();
    expect(znc.s.bouncer).toBe("ZNC");
  });

  test("a reconnect rejoins with the key (#165); that JOIN is not a replay", async () => {
    const { s, srv, welcome, advance, start, events } = setup({ rate: false });
    await start();
    await welcome();
    s.join([{ name: "#open" }, { name: "#locked", key: "sekrit" }]);
    srv.send(":goose!~g@h JOIN #locked");
    srv.send(":goose!~g@h JOIN #open");
    srv.send(":op!o@h MODE #open +k other");
    await flush();
    srv.close();
    await advance(3_000);
    expect(s.channels).toEqual([]);
    await welcome();
    expect(srv.written.filter((l) => l.startsWith("JOIN")).at(-1)).toBe("JOIN #locked,#open sekrit,other");
    srv.send(":goose!~g@h JOIN #locked");
    await flush();
    expect(messages(events, "JOIN").at(-1)).toBe("JOIN #locked replayed=false");
    expect(s.channels).toEqual([{ name: "#locked", key: "sekrit" }]);
  });

  test("a key from MODE +k that a JOIN can't carry is not used for the rejoin, so the other keys stay in place", async () => {
    const { s, srv, welcome, advance, start } = setup({ rate: false });
    await start();
    await welcome();
    s.join([{ name: "#locked", key: "sekrit" }, { name: "#open" }]);
    srv.send(":goose!~g@h JOIN #locked");
    srv.send(":goose!~g@h JOIN #open");
    srv.send(":op!o@h MODE #open +k :a,b");
    await flush();
    srv.close();
    await advance(3_000);
    await welcome();
    expect(srv.written.filter((l) => l.startsWith("JOIN")).at(-1)).toBe("JOIN #locked,#open sekrit");
  });

  test("a PART echo that comes between a /join and its JOIN keeps the key of that /join", async () => {
    const { s, srv, welcome, start } = setup({ rate: false });
    await start();
    await welcome();
    srv.send(":goose!~g@h JOIN #locked");
    await flush();
    s.join([{ name: "#locked", key: "sekrit" }]);
    srv.send(":goose!~g@h PART #locked");
    srv.send(":goose!~g@h JOIN #locked");
    await flush();
    expect(s.channels).toEqual([{ name: "#locked", key: "sekrit" }]);
  });

  test("part: a JOIN that comes before the PART echo does not put you in the channel", async () => {
    const { s, srv, welcome, start } = setup({ rate: false });
    await start();
    await welcome();
    s.part("#a", "");
    expect(srv.written.at(-1)).toBe("PART #a");
    // The JOIN of a /join sent before the PART.
    srv.send(":goose!~g@h JOIN #a");
    await flush();
    expect(s.isIn("#a")).toBe(false);
    srv.send(":goose!~g@h PART #a");
    srv.send(":goose!~g@h JOIN #a");
    await flush();
    expect(s.isIn("#a")).toBe(true);
  });

  test("part: a 442 or 403 answers it, and says so on the event", async () => {
    const { s, srv, welcome, start, events } = setup({ rate: false });
    await start();
    await welcome();
    s.part("#a", "bye");
    s.part("#b", "");
    srv.send(":irc.test 442 goose #a :You're not on that channel");
    srv.send(":irc.test 403 goose #b :No such channel");
    srv.send(":irc.test 442 goose #c :You're not on that channel");
    await flush();
    const answers = events.flatMap((e) =>
      e.kind === "message" && (e.line.msg.command === "442" || e.line.msg.command === "403") ? [e.answersPart] : [],
    );
    expect(answers).toEqual([true, true, false]);
    srv.send(":goose!~g@h JOIN #a");
    await flush();
    expect(s.isIn("#a")).toBe(true);
  });

  test("part: a join you send after it ends it, even if the PART gets no answer", async () => {
    const { s, srv, welcome, start } = setup({ rate: false });
    await start();
    await welcome();
    s.part("#a", "");
    s.join([{ name: "#a" }]);
    srv.send(":goose!~g@h JOIN #a");
    await flush();
    expect(s.isIn("#a")).toBe(true);
  });

  test("wantsIn: true from the join you send, through its echo, until the PART echo", async () => {
    const { s, srv, welcome, start } = setup({ rate: false });
    await start();
    await welcome();
    expect(s.wantsIn("#a")).toBe(false);
    s.join([{ name: "#a" }]);
    expect(s.wantsIn("#a")).toBe(true);
    expect(s.isIn("#a")).toBe(false);
    srv.send(":goose!~g@h JOIN #a");
    await flush();
    expect(s.wantsIn("#a")).toBe(true);
    srv.send(":goose!~g@h PART #a");
    await flush();
    expect(s.wantsIn("#a")).toBe(false);
  });

  test("wantsIn: true for a channel being rejoined after a reconnect, false after leave", async () => {
    const { s, srv, welcome, advance, start } = setup({ rate: false });
    await start();
    await welcome();
    srv.send(":goose!~g@h JOIN #a");
    srv.send(":goose!~g@h JOIN #b");
    await flush();
    srv.close();
    await advance(3_000);
    await welcome();
    expect(s.isIn("#a")).toBe(false);
    expect(s.wantsIn("#a")).toBe(true);
    s.leave("#b");
    expect(s.wantsIn("#b")).toBe(false);
  });

  test("wantsIn: false for a channel no JOIN was sent for (no auto rejoin, or a Bouncer)", async () => {
    const bouncer = [":s 005 goose BOUNCER_NETID=1 :are supported"];
    for (const [o, extra] of [[{ autoRejoin: false }, []], [{}, bouncer]] as const) {
      const { s, srv, welcome, advance, start } = setup({ rate: false, ...o });
      await start();
      await welcome([...extra]);
      srv.send(":goose!~g@h JOIN #a");
      await flush();
      srv.close();
      await advance(3_000);
      await welcome([...extra]);
      expect(s.wantsIn("#a")).toBe(false);
    }
  });

  test("wantsIn: an earlier PART's echo does not cancel a JOIN on the way", async () => {
    const { s, srv, welcome, start } = setup({ rate: false });
    await start();
    await welcome();
    srv.send(":goose!~g@h JOIN #a");
    await flush();
    s.join([{ name: "#a" }]);
    srv.send(":goose!~g@h PART #a");
    await flush();
    expect(s.wantsIn("#a")).toBe(true);
  });

  test("wantsIn: a join with no answer ends with a new connection", async () => {
    const { s, srv, welcome, advance, start } = setup({ rate: false });
    await start();
    await welcome();
    s.join([{ name: "#banned" }]);
    srv.close();
    await advance(3_000);
    await welcome();
    expect(s.wantsIn("#banned")).toBe(false);
  });

  test("part: a new connection ends it", async () => {
    const { s, srv, welcome, advance, start } = setup({ rate: false });
    await start();
    await welcome();
    s.part("#a", "");
    srv.close();
    await advance(3_000);
    await welcome();
    srv.send(":goose!~g@h JOIN #a");
    await flush();
    expect(s.isIn("#a")).toBe(true);
  });

  test("leave: a reconnect does not rejoin it, and its pending key is gone", async () => {
    const { s, srv, welcome, advance, start } = setup({ rate: false });
    await start();
    await welcome();
    srv.send(":goose!~g@h JOIN #a");
    srv.send(":goose!~g@h JOIN #b");
    await flush();
    s.leave("#a");
    srv.close();
    await advance(3_000);
    await welcome();
    expect(srv.written.filter((l) => l.startsWith("JOIN")).at(-1)).toBe("JOIN #b");
  });

  test("History JOINs (event-playback) do not change the channel list", async () => {
    const { s, srv, welcome, start, events } = setup();
    await start();
    await welcome();
    srv.send("BATCH +h chathistory #old");
    srv.send("@batch=h :goose!g@h JOIN #old");
    srv.send("@batch=h :alice!a@h PRIVMSG #old :\x01ACTION waves\x01");
    srv.send("BATCH -h");
    await flush();
    expect(s.channels).toEqual([]);
    const inHistory = events.flatMap((e) => (e.kind === "message" && e.history ? [e.view?.type] : []));
    expect(inHistory).toEqual(["join", "privmsg"]);
    const end = events.find((e) => e.kind === "batch-end");
    expect(end?.kind === "batch-end" && end.batch.type).toBe("chathistory");
  });

  test("open requests reject on disconnect", async () => {
    const { s, srv, welcome, start } = setup();
    await start();
    await welcome();
    const r = s.request("WHOIS", ["bob"]).catch((e: unknown) => e);
    srv.close();
    await flush();
    expect(await r).toBeInstanceOf(DisconnectedError);
  });

  test("our own JOIN echo gives our prefix as others see it; the splitter uses it", async () => {
    const { s, srv, welcome, start } = setup({ rate: false });
    await start();
    await welcome();
    srv.send(":goose!~goose@user/goose JOIN #honk");
    await flush();
    expect(s.self).toEqual({ nick: "goose", user: "~goose", host: "user/goose" });
    const parts = s.say("#honk", "word ".repeat(200));
    expect(parts.length).toBe(3);
    expect(parts.join("")).toBe("word ".repeat(200));
  });

  test("a huge USERLEN and HOSTLEN still leave room for text to a long channel name (#386)", async () => {
    const { s, welcome, start } = setup({ rate: false });
    await start();
    await welcome([":s 005 goose USERLEN=999 HOSTLEN=999999999 :are supported"]);
    expect(s.self).toEqual({ nick: "goose", user: "~" + "u".repeat(18), host: "h".repeat(64) });
    expect(s.say(`#${"c".repeat(199)}`, "hi")).toEqual(["hi"]);
  });

  test("a USERLEN or HOSTLEN that is not plain digits gives the default guess (#386)", async () => {
    const { s, welcome, start } = setup({ rate: false });
    await start();
    await welcome([":s 005 goose USERLEN=1e1 HOSTLEN=0x40 :are supported"]);
    expect(s.self).toEqual({ nick: "goose", user: "~uuuuuuuuuu", host: "h".repeat(63) });
    await welcome([":s 005 goose USERLEN=abc HOSTLEN=2.5 :are supported"]);
    expect(s.self).toEqual({ nick: "goose", user: "~uuuuuuuuuu", host: "h".repeat(63) });
    await welcome([":s 005 goose USERLEN=-1 HOSTLEN=0 :are supported"]);
    expect(s.self).toEqual({ nick: "goose", user: "~uuuuuuuuuu", host: "h".repeat(63) });
  });

  test("send() refuses a line over 510 bytes instead of letting the server cut it", async () => {
    const { s, srv, welcome, start } = setup({ rate: false });
    await start();
    await welcome();
    expect(() => s.send("PART", [Array.from({ length: 60 }, (_, i) => `#channel${i}`).join(",")])).toThrow(InvalidLineError);
    expect(s.send("PART", ["#a"])).toBe(true);
    expect(srv.written.at(-1)).toBe("PART #a");
  });

  test("a late line from an old socket changes nothing", async () => {
    const { s, srv, welcome, start } = setup();
    await start();
    await welcome();
    s.connect(); // a manual reconnect: the first link is aborted
    await flush();
    srv.send(":s 001 goose :a late welcome on the new link is fine");
    await flush();
    expect(s.state.kind).toBe("registered");
  });

  test("using: the end of the block stops the session", async () => {
    const { s, clock } = setup();
    {
      using _ = s;
      s.connect();
      await flush();
    }
    expect(s.state.kind).toBe("stopped");
    expect(clock.active()).toBe(0);
  });

  test("the trace hides PASS, the SASL payload and the IDENTIFY password", async () => {
    const trace: Trace[] = [];
    const { srv, start } = setup({ serverPassword: "srvpw", password: "pw", trace: (t) => trace.push(t) });
    await start();
    srv.send(":s CAP * LS :sasl");
    srv.send(":s CAP * ACK :sasl");
    srv.send("AUTHENTICATE +");
    await flush();
    const out = trace.flatMap((t) => (t.kind === "out" ? [t.text] : []));
    expect(out).toEqual(["CAP LS 302", "PASS <hidden>", "NICK goose", "USER goose 0 * goose", "CAP REQ :sasl", "AUTHENTICATE PLAIN", "AUTHENTICATE <hidden>"]);
    expect(srv.written).toContain("PASS srvpw");
  });
});

describe("Session: subscribe()", () => {
  test("sync, in order, once per event; the state is current when the event is made", async () => {
    const { srv, s, start, welcome } = setup();
    const got: string[] = [];
    s.subscribe((e) => {
      if (e.kind === "message" && e.line.msg.command === "PING") got.push(`PING seen, PONG sent: ${srv.written.at(-1) === "PONG x"}`);
      if (e.kind === "message" && e.line.msg.command === "NICK") got.push(`NICK ctx.nick=${e.ctx.nick}`);
    });
    await start();
    await welcome();
    srv.send("PING :x");
    srv.send(":goose!g@h NICK goose2");
    await flush();
    expect(got).toEqual(["PING seen, PONG sent: true", "NICK ctx.nick=goose2"]);
  });

  test("a subscriber that throws is reported and the others still run", async () => {
    const { s, start, welcome, bugs, events } = setup();
    s.subscribe(() => {
      throw new Error("bug in the manager");
    });
    await start();
    await welcome();
    expect(bugs.length).toBeGreaterThan(5);
    expect(events.some((e) => e.kind === "ready")).toBe(true);
  });
});

/**
 * The server side of SCRAM for `password`, with SHA-256 or SHA-512 (`hash`): the answers
 * to the client's first and final messages. `proof` false sends a wrong server signature.
 */
function scramServer(password: string, proof = true, hash: "sha256" | "sha512" = "sha256", rounds = 4096) {
  const salt = Buffer.from("salty salt");
  const salted = pbkdf2Sync(password, salt, rounds, hash === "sha512" ? 64 : 32, hash);
  const hmac = (k: Buffer, t: string) => createHmac(hash, k).update(t).digest();
  const b64 = (t: string) => Buffer.from(t).toString("base64");
  const unb64 = (line: string) => Buffer.from(line.slice("AUTHENTICATE ".length), "base64").toString();
  let auth = "";
  return {
    first(clientLine: string): string {
      const bare = unb64(clientLine).slice("n,,".length);
      const serverFirst = `r=${bare.split(",r=")[1]}server,s=${salt.toString("base64")},i=${rounds}`;
      auth = `${bare},${serverFirst}`;
      return `AUTHENTICATE ${b64(serverFirst)}`;
    },
    final(clientLine: string): string {
      const final = unb64(clientLine);
      auth += `,${final.slice(0, final.indexOf(",p="))}`;
      const clientKey = hmac(salted, "Client Key");
      const sig = hmac(createHash(hash).update(clientKey).digest(), auth);
      const want = Buffer.from(clientKey.map((b, i) => b ^ sig[i]!)).toString("base64");
      if (final.slice(final.indexOf(",p=") + 3) !== want) throw new Error("wrong client proof");
      const v = proof ? hmac(hmac(salted, "Server Key"), auth).toString("base64") : "AAAA";
      return `AUTHENTICATE ${b64(`v=${v}`)}`;
    },
  };
}

describe("Session: SCRAM (#376)", () => {
  /** Runs the exchange up to the server's proof. */
  async function exchange(
    o: Partial<SessionOptions>,
    { proof = true, list = "PLAIN,SCRAM-SHA-256", hash = "sha256" }: { proof?: boolean; list?: string; hash?: "sha256" | "sha512" } = {},
  ) {
    const t = setup({ username: "user", password: "pencil", ...o });
    const server = scramServer("pencil", proof, hash);
    await t.start();
    t.srv.send(`:s CAP * LS :sasl=${list}`);
    t.srv.send(":s CAP * ACK :sasl");
    await flush();
    t.srv.send("AUTHENTICATE +");
    await flush();
    t.srv.send(server.first(t.srv.written.at(-1)!));
    await proofSent(t.srv);
    t.srv.send(server.final(t.srv.written.at(-1)!));
    await flush();
    return t;
  }

  /** The client proof needs PBKDF2 in the thread pool (#660): more than a flush. */
  const proofSent = (srv: FakeServer) => until(() => isProof(srv.written.at(-1)));
  const isProof = (line = "") => Buffer.from(line.slice("AUTHENTICATE ".length), "base64").toString().startsWith("c=biws,");

  test("lines after the server's first message wait for the proof: the PONG comes after it", async () => {
    const t = setup({ username: "user", password: "pencil" });
    const server = scramServer("pencil");
    await t.start();
    t.srv.send(":s CAP * LS :sasl=SCRAM-SHA-256");
    t.srv.send(":s CAP * ACK :sasl");
    await flush();
    t.srv.send("AUTHENTICATE +");
    await flush();
    t.srv.send(`${server.first(t.srv.written.at(-1)!)}\r\nPING :x`);
    await until(() => t.srv.written.at(-1) === "PONG x");
    expect(isProof(t.srv.written.at(-2))).toBe(true);
  });

  test("the SASL wait starts after the proof: the time to make the key does not count", async () => {
    const t = setup({ username: "user", password: "pencil" });
    // About 50 ms in the thread pool: the clock moves while the key is made.
    const server = scramServer("pencil", true, "sha256", 200_000);
    await t.start();
    t.srv.send(":s CAP * LS :sasl=SCRAM-SHA-256");
    t.srv.send(":s CAP * ACK :sasl");
    await flush();
    t.srv.send("AUTHENTICATE +");
    await flush();
    t.srv.send(server.first(t.srv.written.at(-1)!));
    await flush();
    expect(isProof(t.srv.written.at(-1))).toBe(false);
    t.clock.advance(19_000);
    await proofSent(t.srv);
    await t.advance(2_000);
    expect(t.s.state.kind).toBe("registering");
  });

  test("an attempt that ends while the key is made sends no proof", async () => {
    const t = setup({ username: "user", password: "pencil" });
    const server = scramServer("pencil");
    await t.start();
    t.srv.send(":s CAP * LS :sasl=SCRAM-SHA-256");
    t.srv.send(":s CAP * ACK :sasl");
    await flush();
    t.srv.send("AUTHENTICATE +");
    await flush();
    t.srv.send(server.first(t.srv.written.at(-1)!));
    await flush(1);
    t.s.stop();
    await Bun.sleep(50);
    expect(t.srv.written.some((l) => isProof(l))).toBe(false);
  });

  test("a password and SCRAM offered: a full exchange, 903, registered", async () => {
    const trace: Trace[] = [];
    const { s, srv } = await exchange({ trace: (x) => trace.push(x) });
    expect(srv.written.at(-1)).toBe("AUTHENTICATE +");
    srv.send(":s 900 user user!u@h user :You are now logged in as user");
    srv.send(":s 903 user :SASL authentication successful");
    srv.send(":s 001 user :Welcome");
    await flush();
    expect(srv.written).toContain("CAP END");
    expect(s.state.kind).toBe("registered");
    expect(trace.flatMap((x) => (x.kind === "out" ? [x.text] : []))).toContain("AUTHENTICATE SCRAM-SHA-256");
  });

  test.each(["sasl", "scram"] as const)("authMethod %s on Libera's list: SCRAM-SHA-512, registered", async (authMethod) => {
    const { s, srv } = await exchange({ authMethod }, { list: "ECDSA-NIST256P-CHALLENGE,EXTERNAL,PLAIN,SCRAM-SHA-512", hash: "sha512" });
    expect(srv.written).toContain("AUTHENTICATE SCRAM-SHA-512");
    expect(srv.written.at(-1)).toBe("AUTHENTICATE +");
    srv.send(":s 903 user :SASL authentication successful");
    srv.send(":s 001 user :Welcome");
    await flush();
    expect(s.state.kind).toBe("registered");
  });

  test("a wrong server proof: AUTHENTICATE *, stopped, no PLAIN and no reconnect", async () => {
    const { s, srv, advance } = await exchange({}, { proof: false });
    expect(srv.written.at(-1)).toBe("AUTHENTICATE *");
    expect(s.state).toMatchObject({ kind: "stopped", fatal: { code: "sasl-aborted" } });
    await advance(60_000);
    expect(srv.targets.length).toBe(1);
    expect(srv.written).not.toContain("AUTHENTICATE PLAIN");
  });

  test("authMethod scram on a server with only PLAIN: stopped, and the reason names both SCRAMs", async () => {
    const { s, srv, start } = setup({ username: "user", password: "pencil", authMethod: "scram" });
    await start();
    srv.send(":s CAP * LS :sasl=PLAIN");
    await flush();
    expect(s.state).toMatchObject({ kind: "stopped", fatal: { code: "sasl-mech-unavailable", wanted: "SCRAM-SHA-512 or SCRAM-SHA-256" } });
  });

  test("sasl=PLAIN only, without authMethod scram: PLAIN as before", async () => {
    const { srv, start } = setup({ username: "user", password: "pencil" });
    await start();
    srv.send(":s CAP * LS :sasl=PLAIN");
    srv.send(":s CAP * ACK :sasl");
    await flush();
    expect(srv.written.at(-1)).toBe("AUTHENTICATE PLAIN");
  });
});

describe("Session: SASL (the Atheme rules)", () => {
  test("906 that honk did not cause: waiting with a reason, then a retry that logs in", async () => {
    const { s, srv, start, advance, states } = setup({ password: "pw" });
    await start();
    srv.send(":s CAP * LS :sasl");
    srv.send(":s CAP * ACK :sasl");
    srv.send(":s 906 goose :SASL authentication aborted");
    await flush();
    expect(s.state).toMatchObject({ kind: "waiting", why: "the server's SASL service is not answering (906 SASL authentication aborted)" });
    await advance(2_000);
    expect(srv.targets.length).toBe(2);
    srv.send(":s CAP * LS :sasl");
    srv.send(":s CAP * ACK :sasl");
    srv.send("AUTHENTICATE +");
    srv.send(":s 900 goose goose!g@h goose :You are now logged in");
    srv.send(":s 903 goose :ok");
    srv.send(":s 001 goose :Welcome");
    await flush();
    expect(s.state.kind).toBe("registered");
    expect(states().filter((x) => x === "stopped")).toEqual([]);
  });

  test("no SASL answer for 20 s: the attempt ends with a reason and is retried", async () => {
    const { s, srv, start, advance } = setup({ password: "pw" });
    await start();
    srv.send(":s CAP * LS :sasl");
    srv.send(":s CAP * ACK :sasl");
    await flush();
    expect(srv.written.at(-1)).toBe("AUTHENTICATE PLAIN");
    await advance(19_000);
    expect(s.state.kind).toBe("registering");
    await advance(1_000);
    expect(s.state).toMatchObject({ kind: "waiting", why: "SASL: the server's services did not answer in 20 s" });
    await advance(2_000);
    expect(srv.targets.length).toBe(2);
  });

  test("each AUTHENTICATE from the server starts the 20 s over; a result stops the timer", async () => {
    const { s, srv, start, advance } = setup({ password: "pw" });
    await start();
    srv.send(":s CAP * LS :sasl");
    srv.send(":s CAP * ACK :sasl");
    await advance(15_000);
    srv.send("AUTHENTICATE +");
    await advance(15_000);
    expect(s.state.kind).toBe("registering");
    srv.send(":s 903 goose :ok");
    await advance(25_000);
    expect(s.state.kind).toBe("registering");
    srv.send(":s 001 goose :Welcome");
    await flush();
    expect(s.state.kind).toBe("registered");
  });

  test("NickServ: IDENTIFY after 001, never before; ready waits for 900", async () => {
    const { srv, start, events, advance } = setup({ authMethod: "NickServ", password: "secret", username: "gooseacct" });
    await start();
    srv.send(":s CAP * LS :batch");
    srv.send(":s CAP * ACK :batch");
    await flush();
    expect(srv.written.some((l) => l.includes("IDENTIFY"))).toBe(false);
    expect(srv.written).not.toContain("CAP REQ :sasl");
    srv.send(":s 001 goose :Welcome");
    srv.send(":s 376 goose :End of MOTD");
    await flush();
    // First a WHOIS: the password goes only to the network's real NickServ (#513).
    expect(srv.written).toContain("WHOIS NickServ");
    expect(srv.written.some((l) => l.includes("IDENTIFY"))).toBe(false);
    srv.send(":s 311 goose NickServ NickServ services.lab * :Nickname Services");
    srv.send(":s 312 goose NickServ services.lab :Atheme");
    nickservIsService(srv);
    await flush();
    expect(srv.written.at(-1)).toBe("PRIVMSG NickServ :IDENTIFY gooseacct secret");
    expect(events.some((e) => e.kind === "ready")).toBe(false);
    await advance(2_000);
    srv.send(":s 900 goose goose!g@h gooseacct :You are now logged in as gooseacct");
    await flush();
    const atReady = events.findIndex((e) => e.kind === "ready");
    const ready = events[atReady];
    expect(ready?.kind === "ready" && ready.account).toBe("gooseacct");
    // ready comes after the 900 line.
    const at900 = events.findIndex((e) => e.kind === "message" && e.line.msg.command === "900");
    expect(atReady).toBeGreaterThan(at900);
  });

  test("NickServ: ngIRCd's 310 \"is an IRC service\" counts as a service too", async () => {
    const { srv, start, welcome } = setup({ authMethod: "NickServ", password: "secret" });
    await start();
    await welcome();
    srv.send(":s 311 goose NickServ NickServ services.ngircd * :Nickname Services");
    srv.send(":s 310 goose NickServ :is an IRC service");
    srv.send(":s 318 goose NickServ :End of WHOIS list");
    await flush();
    expect(srv.written.at(-1)).toBe("PRIVMSG NickServ :IDENTIFY goose secret");
  });

  test("NickServ: a user who took the nick while services are down never gets the password", async () => {
    const { srv, start, welcome, events } = setup({ authMethod: "NickServ", password: "secret" });
    await start();
    await welcome();
    srv.send(":s 311 goose NickServ ~mallory 203.0.113.9 * :totally services");
    srv.send(":s 312 goose NickServ irc.lab :Lab");
    srv.send(":s 318 goose NickServ :End of /WHOIS list.");
    await flush();
    expect(srv.written.some((l) => l.includes("secret"))).toBe(false);
    const kinds = events.map((e) => e.kind);
    expect(kinds).toContain("identify-skipped");
    expect(skipReason(events)).toBe("not-a-service");
    // No 900 can come, so ready does not wait for one.
    expect(kinds.indexOf("ready")).toBeGreaterThan(kinds.indexOf("identify-skipped"));
  });

  test("NickServ: no reply to the WHOIS in 10 s: honk says why, and a late reply sends nothing", async () => {
    const { srv, start, welcome, events, advance } = setup({ authMethod: "NickServ", password: "secret" });
    await start();
    await welcome();
    await advance(9_000);
    expect(events.some((e) => e.kind === "ready")).toBe(false);
    await advance(1_000);
    expect(skipReason(events)).toBe("no-reply");
    expect(events.some((e) => e.kind === "ready")).toBe(true);
    nickservIsService(srv);
    await flush();
    expect(srv.written.some((l) => l.includes("secret"))).toBe(false);
    // The late reply is still honk's own: it does not show.
    expect(messages(events, "313")).toHaveLength(0);
    expect(messages(events, "318")).toHaveLength(0);
  });

  test("NickServ: the reply to honk's own WHOIS NickServ is not passed on", async () => {
    const { srv, start, welcome, events } = setup({ authMethod: "NickServ", password: "secret" });
    await start();
    await welcome();
    srv.send(":s 311 goose NickServ NickServ services.lab * :Nickname Services");
    srv.send(":s 313 goose NickServ :is a Network Service");
    // A reply about NickServ that is not part of a WHOIS is passed on, even during the check.
    srv.send(":s 716 goose NickServ :is in +g mode (server-side ignore.)");
    srv.send(":s 318 goose NickServ :End of /WHOIS list.");
    // A WHOIS the user types later shows as always.
    srv.send(":s 311 goose NickServ NickServ services.lab * :Nickname Services");
    srv.send(":s 318 goose NickServ :End of /WHOIS list.");
    await flush();
    expect(messages(events, "311")).toHaveLength(1);
    expect(messages(events, "313")).toHaveLength(0);
    expect(messages(events, "318")).toHaveLength(1);
    expect(messages(events, "716")).toHaveLength(1);
  });

  test("NickServ: with no NickServ online, the password is not sent and honk says why", async () => {
    const { srv, start, welcome, events } = setup({ authMethod: "NickServ", password: "secret" });
    await start();
    await welcome();
    srv.send(":s 401 goose NickServ :No such nick/channel");
    srv.send(":s 318 goose NickServ :End of /WHOIS list.");
    await flush();
    expect(srv.written.some((l) => l.includes("secret"))).toBe(false);
    expect(skipReason(events)).toBe("not-online");
    expect(events.some((e) => e.kind === "ready")).toBe(true);
  });

  test("NickServ: a wrong password gets only a NOTICE, so ready comes 10 s after the IDENTIFY", async () => {
    const { srv, start, events, advance } = setup({ authMethod: "NickServ", password: "wrong" });
    await start();
    srv.send(":s CAP * LS :batch");
    srv.send(":s CAP * ACK :batch");
    srv.send(":s 001 goose :Welcome");
    srv.send(":s 376 goose :End of MOTD");
    await flush();
    // A slow WHOIS reply: the IDENTIFY still gets the whole 10 s for its 900.
    await advance(8_000);
    nickservIsService(srv);
    await flush();
    expect(srv.written.at(-1)).toBe("PRIVMSG NickServ :IDENTIFY goose wrong");
    srv.send(":NickServ!s@services NOTICE goose :Invalid password for goose.");
    await flush();
    await advance(9_000);
    expect(events.some((e) => e.kind === "ready")).toBe(false);
    await advance(1_000);
    const ready = events.find((e) => e.kind === "ready");
    expect(ready?.kind === "ready" && ready.account).toBeUndefined();
    expect(events.some((e) => e.kind === "identify-skipped")).toBe(false);
  });

  test("saslExternal asks for EXTERNAL and sends the client certificate", async () => {
    const { srv, start } = setup({ authMethod: "saslExternal", tls: true, port: 6697, cert: "CERT", key: "KEY" });
    await start();
    srv.send(":s CAP * LS :sasl=PLAIN,EXTERNAL");
    srv.send(":s CAP * ACK :sasl");
    srv.send("AUTHENTICATE +");
    await flush();
    expect(srv.written.slice(-2)).toEqual(["AUTHENTICATE EXTERNAL", "AUTHENTICATE +"]);
    expect(srv.targets[0]).toMatchObject({ cert: "CERT", key: "KEY", tls: true });
  });
});

describe("Session: Bouncers", () => {
  test("soju: a PING fence after 001; our JOINs before its PONG are replays (#51)", async () => {
    const { s, srv, start, events } = setup({ rate: false });
    await start();
    // The order soju really sends (dev/lab results 18-soju-soju.txt): 001, 005, 422, then the JOINs.
    srv.send(":soju.lab CAP * LS :batch server-time soju.im/bouncer-networks");
    srv.send(":soju.lab CAP * ACK :batch server-time soju.im/bouncer-networks");
    srv.send(":soju.lab 001 goose :Welcome to soju, goose");
    await flush();
    expect(srv.written.at(-1)).toBe("PING :honk-replay-1");
    srv.send(":soju.lab 005 * BOUNCER_NETID=1 CASEMAPPING=ascii :are supported");
    srv.send(":soju.lab 422 goose :Use /motd to read the message of the day");
    srv.send(":goose!goose@h JOIN #honk");
    srv.send(":goose!goose@h JOIN #rust");
    await flush();
    expect(events.some((e) => e.kind === "ready")).toBe(false);
    srv.send(":soju.lab PONG soju.lab honk-replay-1");
    srv.send(":goose!goose@h JOIN #new");
    await flush();
    expect(messages(events, "JOIN")).toEqual(["JOIN #honk replayed=true", "JOIN #rust replayed=true", "JOIN #new replayed=false"]);
    const ready = events.find((e) => e.kind === "ready");
    expect(ready?.kind === "ready" && ready.restored).toEqual(["#honk", "#rust"]);
    expect(s.channels.map((c) => c.name)).toEqual(["#honk", "#rust", "#new"]);
    expect(srv.written.filter((l) => l.startsWith("JOIN"))).toEqual([]);
  });

  test("a Bouncer known only by BOUNCER_NETID gets its fence at the end of the MOTD", async () => {
    const { srv, start, events } = setup();
    await start();
    srv.send(":b CAP * LS :batch");
    srv.send(":b CAP * ACK :batch");
    srv.send(":b 001 goose :Welcome");
    srv.send(":b 005 goose BOUNCER_NETID=7 :are supported");
    await flush();
    expect(srv.written.some((l) => l.startsWith("PING :honk-replay"))).toBe(false);
    srv.send(":b 376 goose :End");
    await flush();
    expect(srv.written.at(-1)).toBe("PING :honk-replay-1");
    srv.send(":goose!g@h JOIN #a");
    srv.send(":b PONG b honk-replay-1");
    await flush();
    expect(messages(events, "JOIN")).toEqual(["JOIN #a replayed=true"]);
    expect(events.filter((e) => e.kind === "ready").length).toBe(1);
  });

  test("no PONG for the fence: ready after 30 s anyway", async () => {
    const { srv, start, events, advance } = setup();
    await start();
    srv.send(":soju.lab CAP * LS :soju.im/bouncer-networks");
    srv.send(":soju.lab CAP * ACK :soju.im/bouncer-networks");
    srv.send(":soju.lab 001 goose :Welcome");
    srv.send(":soju.lab 422 goose :No MOTD");
    await flush();
    await advance(29_000);
    expect(events.some((e) => e.kind === "ready")).toBe(false);
    await advance(1_000);
    expect(events.some((e) => e.kind === "ready")).toBe(true);
  });

  test("lag: no probe while the replay fence waits, so the replay does not count as lag", async () => {
    const { srv, start, advance } = setup({ timeouts: { replay: 60_000 } });
    await start();
    srv.send(":soju.lab CAP * LS :soju.im/bouncer-networks");
    srv.send(":soju.lab CAP * ACK :soju.im/bouncer-networks");
    srv.send(":soju.lab 001 goose :Welcome");
    srv.send(":soju.lab 422 goose :No MOTD");
    await advance(35_000);
    expect(srv.written.some((l) => l.startsWith("PING :honk-lag-"))).toBe(false);
    srv.send(":soju.lab PONG soju.lab honk-replay-1");
    await advance(30_000);
    expect(srv.written.some((l) => l.startsWith("PING :honk-lag-"))).toBe(true);
  });

  test("a server that is not a Bouncer gets no fence; ready at the end of the MOTD", async () => {
    const { srv, start, welcome, events } = setup();
    await start();
    await welcome();
    expect(srv.written.some((l) => l.startsWith("PING"))).toBe(false);
    expect(events.filter((e) => e.kind === "ready").length).toBe(1);
  });

  test("ZNC: a second 001 resets ISUPPORT, asks for caps again after CAP NEW, marks the JOINs, no rejoin", async () => {
    const { s, srv, start, events } = setup({ rate: false, window: false });
    await start();
    srv.send(":irc.znc.in CAP unknown-nick LS :batch server-time echo-message znc.in/batch znc.in/playback znc.in/server-time-iso");
    srv.send(":irc.znc.in CAP unknown-nick ACK :batch server-time echo-message");
    srv.send(":ergo.lab 001 goose :Welcome");
    srv.send(":ergo.lab 005 goose NETWORK=HonkLab CHATHISTORY=1000 :are supported");
    srv.send(":ergo.lab 376 goose :End");
    srv.send(":goose!~u@h JOIN #honk");
    srv.send(":irc.znc.in PONG irc.znc.in honk-replay-1");
    srv.send(":irc.znc.in CAP goose DEL :account-notify");
    srv.send(":irc.znc.in CAP goose NEW :account-notify");
    srv.send(":ergo.lab 001 goose :Welcome again");
    await flush();
    expect(s.isupport.has("CHATHISTORY")).toBe(false);
    expect(srv.written).toContain("CAP REQ :account-notify");
    srv.send(":ergo.lab 005 goose NETWORK=HonkLab :are supported");
    srv.send(":ergo.lab 376 goose :End");
    srv.send(":goose!~u@h JOIN #honk");
    srv.send(":irc.znc.in PONG irc.znc.in honk-replay-2");
    await flush();
    expect(srv.written.filter((l) => l.startsWith("JOIN"))).toEqual([]);
    const got = events.flatMap((e) =>
      e.kind === "message" && e.line.msg.command === "JOIN"
        ? [`JOIN replayed=${e.replayed}`]
        : e.kind === "registered" || e.kind === "ready"
          ? [e.kind]
          : [],
    );
    expect(got).toEqual(["registered", "JOIN replayed=true", "ready", "registered", "JOIN replayed=true", "ready"]);
  });
});

describe("Session: join() and CHANLIMIT", () => {
  test("a channel past CHANLIMIT is not sent; the result says why", async () => {
    const { s, srv, start, welcome } = setup({ rate: false });
    await start();
    await welcome([":s 005 goose CHANLIMIT=#&:2 :are supported"]);
    srv.send(":goose!g@h JOIN #a");
    await flush();
    const r = s.join([{ name: "#a" }, { name: "&b" }, { name: "#c" }, { name: "#d", key: "k" }]);
    expect(r.lines).toEqual(["JOIN #a,&b"]);
    expect(r.refused).toEqual([
      { name: "#c", limit: 2, prefixes: "#&", reason: "You are in 2 channels that start with # or &, the most this server allows." },
      { name: "#d", limit: 2, prefixes: "#&", reason: "You are in 2 channels that start with # or &, the most this server allows." },
    ]);
    expect(srv.written.filter((l) => l.startsWith("JOIN"))).toEqual(["JOIN #a,&b"]);
  });

  test("a name or key that would break the JOIN line is not sent; the result says why", async () => {
    const { s, srv, start, welcome } = setup();
    await start();
    await welcome();
    const reason = "A channel name or key can't hold a space, a comma or a line break.";
    const r = s.join([
      { name: "#ok", key: "k" },
      { name: "#x", key: "k\r\nPRIVMSG NickServ :SET PASSWORD evil" },
      { name: "#y", key: "a,b" },
      { name: "#a b" },
      { name: "#nul\0" },
    ]);
    expect(r.lines).toEqual(["JOIN #ok k"]);
    expect(r.refused).toEqual(["#x", "#y", "#a b", "#nul\0"].map((name) => ({ name, reason })));
    expect(srv.written.filter((l) => l.startsWith("JOIN"))).toEqual(["JOIN #ok k"]);
  });

  test("without CHANLIMIT every channel is sent", async () => {
    const { s, start, welcome } = setup();
    await start();
    await welcome();
    expect(s.join([{ name: "#a" }, { name: "#b" }])).toEqual({ lines: ["JOIN #a,#b"], refused: [] });
  });
});

describe("Session: read markers", () => {
  test("markRead sends MARKREAD with a timestamp, or asks without one; only with draft/read-marker", async () => {
    const a = setup({ rate: false, window: false });
    await a.start();
    await a.welcome([], "batch draft/read-marker");
    expect(a.s.markRead("#honk", Date.UTC(2026, 10, 27, 9, 2, 41, 8))).toBe(true);
    expect(a.s.markRead("bob")).toBe(true);
    expect(a.srv.written.slice(-2)).toEqual(["MARKREAD #honk timestamp=2026-11-27T09:02:41.008Z", "MARKREAD bob"]);
    a.srv.send(":goose!g@h MARKREAD #honk timestamp=2026-11-27T09:02:41.008Z");
    await flush();
    const mark = a.events.findLast((e) => e.kind === "message");
    expect(mark?.kind === "message" && mark.view).toEqual({ type: "markread", target: "#honk", time: Date.UTC(2026, 10, 27, 9, 2, 41, 8) });

    const b = setup();
    await b.start();
    await b.welcome();
    expect(b.s.markRead("#honk", 0)).toBe(false);
    expect(b.srv.written.some((l) => l.startsWith("MARKREAD"))).toBe(false);
  });

  test("draft/read-marker is in the caps honk asks for", async () => {
    const { srv, start } = setup();
    await start();
    srv.send(":s CAP * LS :batch draft/read-marker ergo.chat/nope");
    await flush();
    expect(srv.written.at(-1)).toBe("CAP REQ :batch draft/read-marker");
  });
});

describe("Session: what the switch-over needs", () => {
  /** node:tls's error for a certificate whose name does not match, with that certificate. */
  const altnameError = (cert: { subjectaltname: string; fingerprint256?: string }) =>
    Object.assign(new Error("Hostname/IP does not match certificate's altnames"), { code: "ERR_TLS_CERT_ALTNAME_INVALID", cert });

  test("the layer's PING tokens never look like delivery.ts's honk-<n>", async () => {
    const { srv, start, welcome, advance } = setup({ window: { bytes: 4096, lines: 1 }, rate: false });
    await start();
    srv.send(":s CAP * LS :soju.im/bouncer-networks");
    srv.send(":s CAP * ACK :soju.im/bouncer-networks");
    await welcome([], "batch");
    await advance(65_000);
    const tokens = srv.written.flatMap((l) => (l.startsWith("PING :") ? [l.slice(6)] : []));
    expect(tokens).toEqual(["honk-replay-1", "honk-lag-1", "honk-live-1"]);
    expect(tokens.some((t) => /^honk-\d+$/.test(t))).toBe(false);
  });

  test("a failed connect keeps the error code: ECONNREFUSED, or a certificate code", async () => {
    const a = setup();
    a.srv.failNext(Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:6667"), { code: "ECONNREFUSED" }));
    await a.start();
    expect(a.s.state).toMatchObject({ kind: "waiting", code: "ECONNREFUSED" });
    const b = setup({ tls: true, port: 6697 });
    b.srv.failNext(Object.assign(new Error("certificate has expired"), { code: "CERT_HAS_EXPIRED" }));
    await b.start();
    expect(b.s.state).toMatchObject({ kind: "stopped", code: "CERT_HAS_EXPIRED", fatal: { code: "tls-failed" } });
  });

  test("TLS to a plain-text IRC port: one plain probe with CAP LS, then a stop that says so", async () => {
    const { s, srv, start } = setup({ tls: true, port: 7000 });
    srv.failNext(Object.assign(new Error("WRONG_VERSION_NUMBER"), { code: "ERR_SSL_WRONG_VERSION_NUMBER" }));
    await start();
    expect(srv.written).toEqual(["CAP LS 302"]);
    srv.send(":tantalum.libera.chat NOTICE * :*** Checking Ident");
    await flush();
    expect(s.state).toMatchObject({ kind: "stopped", fatal: { code: "no-tls" } });
    expect(srv.targets.map((t) => [t.port, t.tls])).toEqual([
      [7000, true],
      [7000, false],
    ]);
    expect(srv.open).toBe(false);
  });

  test("a server that took the connection but never answered the TLS hello gets the plain probe too (#321)", async () => {
    const { s, srv, start } = setup({ tls: true, port: 7000 });
    srv.failNext(Object.assign(new Error("connect timed out after 30 s"), { code: TLS_HANDSHAKE_TIMEOUT }));
    await start();
    expect(srv.written).toEqual(["CAP LS 302"]);
    srv.send(":irc.example.org NOTICE * :*** Looking up your hostname");
    await flush();
    expect(s.state).toMatchObject({ kind: "stopped", fatal: { code: "no-tls" } });
  });

  test("a probe that gets no IRC line backs off and retries TLS, as before", async () => {
    // ERROR: a TLS-only port may say "use TLS" in plain text. "220": an SMTP server.
    for (const answer of ["HTTP/1.1 400 Bad Request", "ERROR :Closing link (This port is for TLS only)", "220 mail.example.org ESMTP", undefined]) {
      const { s, srv, start, advance } = setup({ tls: true, port: 7000 });
      srv.failNext(Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }));
      await start();
      if (answer) srv.send(answer);
      else await advance(5_000);
      await flush();
      expect(s.state).toMatchObject({ kind: "waiting", code: "ECONNRESET" });
    }
  });

  test("one probe per connect: a port that keeps resetting TLS costs no plain link on each retry", async () => {
    const { srv, start, advance } = setup({ tls: true, port: 7000 });
    srv.failNext(Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }));
    await start();
    srv.send("HTTP/1.1 400 Bad Request");
    await flush();
    srv.failNext(Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }));
    await advance(5_000);
    expect(srv.targets.map((t) => t.tls)).toEqual([true, false, true]);
  });

  test("the probe reads lines as the read loop does: a blank line first, or tags", async () => {
    const { s, srv, start } = setup({ tls: true, port: 7000 });
    srv.failNext(Object.assign(new Error("WRONG_VERSION_NUMBER"), { code: "ERR_SSL_WRONG_VERSION_NUMBER" }));
    await start();
    srv.send("");
    srv.send("@time=2026-11-30T00:00:00Z :srv NOTICE * :*** Looking up your hostname");
    await flush();
    expect(s.state).toMatchObject({ kind: "stopped", fatal: { code: "no-tls" } });
  });

  test("no probe for a refused connection, a timeout, or a server with an STS policy", async () => {
    const refused = setup({ tls: true, port: 6697 });
    refused.srv.failNext(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }));
    await refused.start();
    expect(refused.srv.targets).toHaveLength(1);
    // A host that is down times out too: no extra connection on each retry.
    const timedOut = setup({ tls: true, port: 6697 });
    timedOut.srv.failNext(new Error("connect timed out after 30 s"));
    await timedOut.start();
    expect(timedOut.srv.targets).toHaveLength(1);
    const stored = memoryStsStore();
    stored.set("irc.test", { port: 6697, duration: 300, expiresAt: 1_000_000 + 300_000 });
    const tlsWithPolicy = setup({ tls: true, port: 6697, sts: stored });
    tlsWithPolicy.srv.failNext(Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }));
    await tlsWithPolicy.start();
    expect(tlsWithPolicy.srv.targets).toHaveLength(1);
    const sts = memoryStsStore();
    sts.set("irc.test", { port: 6697, duration: 300, expiresAt: 1_000_000 + 300_000 });
    const pinned = setup({ sts });
    pinned.srv.failNext(Object.assign(new Error("WRONG_VERSION_NUMBER"), { code: "ERR_SSL_WRONG_VERSION_NUMBER" }));
    await pinned.start();
    expect(pinned.srv.targets).toHaveLength(1);
    expect(pinned.s.state).toMatchObject({ kind: "waiting" });
  });

  test("no probe after an STS upgrade in this run, with no stored policy", async () => {
    const { s, srv, start, clock } = setup();
    await start();
    srv.failNext(Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }));
    srv.send(":s CAP * LS :sts=port=6697");
    await flush();
    clock.advance(0);
    await flush();
    expect(srv.targets.map((t) => [t.port, t.tls])).toEqual([
      [6667, false],
      [6697, true],
    ]);
    expect(s.state).toMatchObject({ kind: "waiting", code: "ECONNRESET" });
  });

  test("the pinned fingerprint goes with each TLS target, also after an STS upgrade (#180)", async () => {
    const pin = "6C:BA:6D:CD:E5:AB:D0:54:7F:7A:A8:64:8D:84:76:76:EC:53:1F:4A:C7:0B:76:CE:34:03:05:B8:2D:E5:F2:A2";
    const { srv, start, clock } = setup({ fingerprint: pin });
    await start();
    srv.send(":s CAP * LS :sts=port=6697");
    await flush();
    clock.advance(0);
    await flush();
    expect(srv.targets.at(-1)).toMatchObject({ port: 6697, tls: true, fingerprint: pin });
  });

  test("a self-signed certificate after an STS upgrade gets no pin offer: the upgrade must hold (#180)", async () => {
    const { s, srv, start, clock } = setup();
    await start();
    srv.failNext(Object.assign(new Error("self signed certificate"), { code: "DEPTH_ZERO_SELF_SIGNED_CERT" }));
    srv.send(":s CAP * LS :sts=port=6697");
    await flush();
    clock.advance(0);
    await flush();
    expect(s.state).toMatchObject({ kind: "stopped", fatal: { code: "tls-failed" } });
    expect(s.state.kind === "stopped" && s.state.fatal?.code === "tls-failed" && s.state.fatal.pinnable).toBeFalsy();
  });

  test("a self-signed certificate from the config's own TLS port gets a pin offer (#180)", async () => {
    const { s, srv, start } = setup({ tls: true, port: 6697 });
    srv.failNext(Object.assign(new Error("self signed certificate"), { code: "DEPTH_ZERO_SELF_SIGNED_CERT" }));
    await start();
    expect(s.state).toMatchObject({ kind: "stopped", fatal: { code: "tls-failed", pinnable: true } });
  });

  test("a certificate for another host name keeps the names it is for", async () => {
    const { s, srv, start } = setup({ tls: true, port: 6697 });
    srv.failNext(altnameError({ subjectaltname: "DNS:ircs.overthewire.org" }));
    await start();
    expect(s.state).toMatchObject({ kind: "stopped", fatal: { code: "tls-failed", names: ["ircs.overthewire.org"] } });
  });

  test("a certificate for another host name keeps no fingerprint: the error offers no pin (#489)", async () => {
    const { s, srv, start } = setup({ tls: true, port: 6697 });
    const fp = "6C:BA:6D:CD:E5:AB:D0:54:7F:7A:A8:64:8D:84:76:76:EC:53:1F:4A:C7:0B:76:CE:34:03:05:B8:2D:E5:F2:A2";
    srv.failNext(altnameError({ subjectaltname: "DNS:irc.libera.chat", fingerprint256: fp }));
    await start();
    expect(s.state).toMatchObject({ kind: "stopped", fatal: { code: "tls-failed", names: ["irc.libera.chat"] } });
    expect(s.state.kind === "stopped" && s.state.fatal?.code === "tls-failed" && s.state.fatal.fingerprint).toBeUndefined();
  });
  test("a line over 64 KiB is an event, not a bug", async () => {
    const { srv, start, events, bugs } = setup();
    await start();
    srv.send(":s NOTICE * :" + "x".repeat(70_000));
    srv.send("PING :after");
    await flush();
    expect(events.filter((e) => e.kind === "too-long").length).toBe(1);
    expect(bugs).toEqual([]);
    expect(srv.written.at(-1)).toBe("PONG after");
  });

  test("reconnect(why) ends the attempt and waits for the backoff", async () => {
    const { s, srv, start, welcome, advance } = setup();
    await start();
    await welcome();
    s.reconnect("the connection looks dead");
    expect(s.state).toMatchObject({ kind: "waiting", why: "the connection looks dead" });
    await advance(2_000);
    expect(srv.targets.length).toBe(2);
  });

  test("each nick retry is an event", async () => {
    const { srv, start, events } = setup();
    await start();
    srv.send(":s 433 * goose :Nickname is already in use");
    await flush();
    expect(events.find((e) => e.kind === "nick-retry")).toMatchObject({ tried: "goose", next: "goose_", numeric: "433" });
  });

  test("altNicks: a refused nick moves to the next alternative, in order (#364)", async () => {
    const { s, srv, start, events } = setup({ altNicks: () => ["goose_", "gooseirc"] });
    await start();
    srv.send(":s 433 * goose :Nickname is already in use");
    srv.send(":s 433 * goose_ :Nickname is already in use");
    srv.send(":s 001 gooseirc :Welcome");
    await flush();
    expect(srv.written.filter((l) => l.startsWith("NICK"))).toEqual(["NICK goose", "NICK goose_", "NICK gooseirc"]);
    expect(events.flatMap((e) => (e.kind === "nick-retry" ? [`${e.tried} -> ${e.next}`] : []))).toEqual([
      "goose -> goose_",
      "goose_ -> gooseirc",
    ]);
    expect(s.nick).toBe("gooseirc");
  });

  test("a 'sent' event says when a paced line really left the queue", async () => {
    const { s, start, welcome, events, advance, clock } = setup({ window: false });
    const at: number[] = [];
    s.subscribe((e) => {
      if (e.kind === "sent") at.push(clock.now() - 1_000_000);
    });
    await start();
    await welcome();
    for (let i = 0; i < 7; i++) s.send("PRIVMSG", ["#c", `line ${i}`]);
    await advance(3_000);
    const sent = events.flatMap((e) => (e.kind === "sent" ? [e.line] : []));
    expect(sent).toEqual(Array.from({ length: 7 }, (_, i) => `PRIVMSG #c :line ${i}`));
    // A burst of 5, then 1 per second: the last two left 1 s and 2 s later.
    expect(at).toEqual([0, 0, 0, 0, 0, 1000, 2000]);
  });

  test("a window marker is a 'sent' event too, after the lines it confirms", async () => {
    const { s, start, welcome, events } = setup({ rate: false });
    await start();
    await welcome();
    s.send("PRIVMSG", ["#c", "one"]);
    s.send("PRIVMSG", ["#c", "two"]);
    await flush();
    const sent = events.flatMap((e) => (e.kind === "sent" ? [`${e.lane} ${e.line}`] : []));
    expect(sent).toEqual(["user PRIVMSG #c one", "user PRIVMSG #c two", "immediate PING :honk-w1"]);
  });

  test("a waiting state counts the failures in a row", async () => {
    const { s, srv, start } = setup();
    await start();
    srv.close();
    await flush();
    expect(s.state).toMatchObject({ kind: "waiting", failures: 1 });
  });

  test("pacing can be turned off: 50 lines go out at once", async () => {
    const { s, srv, start, welcome } = setup({ rate: false, window: false });
    await start();
    await welcome();
    for (let i = 0; i < 50; i++) s.send("PRIVMSG", ["#c", `l${i}`]);
    expect(srv.written.filter((l) => l.startsWith("PRIVMSG")).length).toBe(50);
  });

  test("sendRaw sends the text as typed; only CR, LF and NUL are refused", async () => {
    const { s, srv, start, welcome } = setup({ rate: false, window: false });
    await start();
    await welcome();
    expect(s.sendRaw("MODE #c +b :weird mask")).toBe(true);
    expect(s.sendRaw("PRIVMSG #a b :c")).toBe(true);
    expect(srv.written.slice(-2)).toEqual(["MODE #c +b :weird mask", "PRIVMSG #a b :c"]);
    expect(() => s.sendRaw("PRIVMSG #a :x\r\nQUIT")).toThrow(InvalidLineError);
  });

  test("the default caps: read markers, redaction and multiline, not bouncer-networks yet", () => {
    expect(DEFAULT_CAPS).toContain("draft/read-marker");
    expect(DEFAULT_CAPS).toContain("draft/message-redaction");
    expect(DEFAULT_CAPS).toContain("draft/multiline");
    expect(DEFAULT_CAPS).not.toContain("soju.im/bouncer-networks");
  });

  test("ctx.fold matches honk's nameKey (ADR 0002): rfc1459 folds ^ to ~", async () => {
    const { start, welcome, events } = setup();
    await start();
    await welcome([":s 005 goose CASEMAPPING=rfc1459 :are supported"]);
    const ctx = events.at(-1)?.ctx;
    expect(ctx?.fold("#Honk[^]")).toBe(nameKey("#Honk[^]", "rfc1459"));
    expect(ctx?.fold("#Honk[^]")).toBe("#honk{~}");
  });

  test("our own NICK: nickBefore is the old nick, ctx.nick the new one", async () => {
    const { srv, start, welcome, events } = setup();
    await start();
    await welcome();
    srv.send(":goose!g@h NICK goose2");
    srv.send(":goose2!g@h PRIVMSG #c :hi");
    await flush();
    const m = events.filter((e) => e.kind === "message").slice(-2);
    expect(m.map((e) => e.kind === "message" && [e.nickBefore, e.ctx.nick])).toEqual([
      ["goose", "goose2"],
      ["goose2", "goose2"],
    ]);
  });
});

describe("Session: review fixes", () => {
  test("with an STS policy, only a certificate error is fatal; ECONNREFUSED and ENOTFOUND back off and stay on TLS", async () => {
    const sts = memoryStsStore();
    sts.set("irc.test", { port: 6697, duration: 300, expiresAt: 1_000_000 + 300_000 });
    const { s, srv, start, advance } = setup({ sts });
    srv.failNext(Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:6697"), { code: "ECONNREFUSED" }));
    await start();
    expect(s.state).toMatchObject({ kind: "waiting", code: "ECONNREFUSED" });
    srv.failNext(Object.assign(new Error("getaddrinfo ENOTFOUND irc.test"), { code: "ENOTFOUND" }));
    await advance(2_000);
    expect(s.state).toMatchObject({ kind: "waiting", code: "ENOTFOUND" });
    srv.failNext(Object.assign(new Error("certificate has expired"), { code: "CERT_HAS_EXPIRED" }));
    await advance(4_000);
    // The stop says the TLS came from the policy, and until when.
    expect(s.state).toMatchObject({ kind: "stopped", code: "CERT_HAS_EXPIRED", fatal: { code: "tls-failed", stsUntil: 1_000_000 + 300_000 } });
    expect(srv.targets.map((t) => [t.port, t.tls])).toEqual([
      [6697, true],
      [6697, true],
      [6697, true],
    ]);
  });

  test("our own JOIN, CHGHOST and NICK inside History change neither our nick nor our host", async () => {
    const { s, srv, start, welcome } = setup();
    await start();
    await welcome();
    srv.send(":goose!~goose@user/goose JOIN #honk");
    srv.send("BATCH +h chathistory #honk");
    srv.send("@batch=h :goose!~old@old.host JOIN #honk");
    srv.send("@batch=h :goose!~old@old.host CHGHOST ~x other.host");
    srv.send("@batch=h :goose!~old@old.host NICK goose_then");
    srv.send("BATCH -h");
    srv.send("BATCH +z znc.in/playback #honk");
    srv.send("@batch=z :goose!~old@old.host NICK goose_znc");
    srv.send("BATCH -z");
    await flush();
    expect(s.nick).toBe("goose");
    expect(s.self).toEqual({ nick: "goose", user: "~goose", host: "user/goose" });
  });

  test("connect() during a live attempt rejects its requests and closes its open batches", async () => {
    const { s, srv, start, welcome, events } = setup();
    await start();
    await welcome();
    const r = s.request("WHOIS", ["bob"]).catch((e: unknown) => e);
    srv.send("BATCH +n netsplit a b");
    await flush();
    s.connect();
    await flush();
    expect(await Promise.race([r, flush(1).then(() => "still pending")])).toBeInstanceOf(DisconnectedError);
    const end = events.find((e) => e.kind === "batch-end");
    expect(end?.kind === "batch-end" && end.batch.incomplete).toBe(true);
  });

  test("a request's timeout starts when its line is sent: a CHATHISTORY behind a 50-line paste", async () => {
    const { s, srv, start, welcome, advance } = setup({ window: false });
    await start();
    await welcome();
    for (let i = 0; i < 50; i++) s.send("PRIVMSG", ["#c", `l${i}`]);
    let settled = false;
    const r = s.request("CHATHISTORY", ["LATEST", "#c", "*", "10"], { lane: "background" });
    void r.then(
      () => (settled = true),
      () => (settled = true),
    );
    // A burst of 5, then 1 line per second: the 50th PRIVMSG leaves at 45 s.
    await advance(44_000);
    expect(settled).toBe(false);
    expect(srv.written.some((l) => l.includes("CHATHISTORY"))).toBe(false);
    await advance(3_000);
    expect(srv.written.find((l) => l.includes("CHATHISTORY"))).toBe("@label=h1 CHATHISTORY LATEST #c * 10");
    await advance(20_000);
    srv.send("@label=h1 BATCH +x chathistory #c");
    srv.send("BATCH -x");
    await flush();
    expect((await r).kind).toBe("batch");
  });

  test("the trace hides a NickServ password with spaces, its echo, a raw PASS or OPER, and every SASL chunk", async () => {
    const nsTrace: Trace[] = [];
    const ns = setup({
      authMethod: "NickServ",
      password: "correct horse battery",
      username: "gooseacct",
      rate: false,
      window: false,
      trace: (t) => nsTrace.push(t),
    });
    await ns.start();
    await ns.welcome();
    nickservIsService(ns.srv);
    ns.srv.send(":goose!g@h PRIVMSG NickServ :IDENTIFY gooseacct correct horse battery");
    await flush();
    ns.s.sendRaw("pass hunter2");
    ns.s.sendRaw("OPER admin s3cret");
    ns.s.sendRaw("PRIVMSG NickServ :IDENTIFY just one secret phrase");
    ns.s.sendRaw("NS IDENTIFY gooseacct correct horse");
    const texts = nsTrace.flatMap((t) => (t.kind === "note" ? [] : [t.text]));
    expect(texts).toContain("PRIVMSG NickServ :IDENTIFY gooseacct <hidden>");
    expect(texts).toContain(":goose!g@h PRIVMSG NickServ :IDENTIFY gooseacct <hidden>");
    expect(texts).toContain("pass <hidden>");
    expect(texts).toContain("OPER admin <hidden>");
    expect(texts).toContain("PRIVMSG NickServ :IDENTIFY <hidden>");
    expect(texts).toContain("NS IDENTIFY gooseacct <hidden>");
    expect(texts.filter((t) => /horse|hunter2|s3cret|secret phrase/.test(t))).toEqual([]);

    // A long password: its SASL payload takes two AUTHENTICATE lines.
    const traced: Trace[] = [];
    const sasl = setup({ password: "p".repeat(400), trace: (t) => traced.push(t) });
    await sasl.start();
    sasl.srv.send(":s CAP * LS :sasl");
    sasl.srv.send(":s CAP * ACK :sasl");
    sasl.srv.send("AUTHENTICATE +");
    await flush();
    const auth = traced.flatMap((t) => (t.kind === "out" && t.text.startsWith("AUTHENTICATE") ? [t.text] : []));
    expect(auth).toEqual(["AUTHENTICATE PLAIN", "AUTHENTICATE <hidden>", "AUTHENTICATE <hidden>"]);
  });

  test("say() and join() return nothing when not registered, since nothing was sent", async () => {
    const { s, srv, start } = setup();
    await start();
    expect(s.say("#c", "hi")).toEqual([]);
    expect(s.join([{ name: "#c", key: "k" }])).toEqual({ lines: [], refused: [] });
    expect(srv.written.some((l) => l.startsWith("PRIVMSG") || l.startsWith("JOIN"))).toBe(false);
  });
});

describe("the connect timeout with a proxy (#377)", () => {
  /** A transport whose open() waits until it is aborted, as a proxy that says nothing. */
  const hanging = {
    open: (_t: unknown, signal: AbortSignal) =>
      new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })),
  };
  const proxy = { host: "127.0.0.1", port: 9050, resolve: "proxy" } as const;
  const why = (events: ProtocolEvent[]) =>
    events.flatMap((e) => (e.kind === "state" && e.state.kind === "waiting" ? [e.state.why] : []));

  test("through a proxy, honk waits 60 s, since Tor may take that long to reach an onion", async () => {
    const { s, events, advance } = setup({ transport: hanging, proxy });
    s.connect();
    await advance(59_000);
    expect(why(events)).toEqual([]);
    await advance(2_000);
    expect(why(events)).toEqual(["connect timed out after 60 s"]);
    s.stop();
  });

  test("without a proxy it stays 15 s, and a timeout a caller sets wins", async () => {
    const plain = setup({ transport: hanging });
    plain.s.connect();
    await plain.advance(16_000);
    expect(why(plain.events)).toEqual(["connect timed out after 15 s"]);
    plain.s.stop();
    const set = setup({ transport: hanging, proxy, timeouts: { connect: 5_000 } });
    set.s.connect();
    await set.advance(6_000);
    expect(why(set.events)).toEqual(["connect timed out after 5 s"]);
    set.s.stop();
  });
});

describe("a burst of lines (#198)", () => {
  /** A session whose every PRIVMSG takes `ms` on the clock, and what ran in which order. */
  async function slowLines(ms: number) {
    const bursts: boolean[] = [];
    const t = setup({ onReadBurst: (reading) => bursts.push(reading) });
    const order: string[] = [];
    t.s.subscribe((ev) => {
      if (ev.kind !== "message" || ev.line.msg.command !== "PRIVMSG") return;
      order.push(ev.line.msg.params[1]!);
      t.clock.advance(ms);
    });
    await t.start();
    await t.welcome();
    return { ...t, bursts, order };
  }

  test("pauses after 8 ms of work, so other work runs, and says when the burst starts and ends", async () => {
    const t = await slowLines(3);
    const lines = Array.from({ length: 10 }, (_, i) => `:fern!f@h PRIVMSG #c :${i}`);
    t.srv.send(lines.join("\r\n"));
    setImmediate(() => t.order.push("other work"));
    await flush(20);
    // 3 ms each: the pause comes after the third line, once the slice is over 8 ms.
    expect(t.order).toEqual(["0", "1", "2", "other work", "3", "4", "5", "6", "7", "8", "9"]);
    expect(t.bursts).toEqual([true, false]);
  });

  test("quick lines need no pause and start no burst", async () => {
    const t = await slowLines(0);
    t.srv.send(Array.from({ length: 50 }, (_, i) => `:fern!f@h PRIVMSG #c :${i}`).join("\r\n"));
    setImmediate(() => t.order.push("other work"));
    await flush(20);
    expect(t.order.indexOf("other work")).toBe(50);
    expect(t.bursts).toEqual([]);
  });

  test("chunks that end with an error in a burst end the burst at once", async () => {
    const bursts: boolean[] = [];
    let now = 0;
    const burst = new ReadBurst((reading) => bursts.push(reading), () => now);
    async function* source() {
      yield "a";
      throw new Error("reset");
    }
    try {
      for await (const _ of burst.chunks(source())) {
        now += 20;
        if (burst.due()) await burst.pause();
      }
    } catch {
      expect(bursts).toEqual([true, false]);
    }
    expect(bursts).toEqual([true, false]);
  });

  test("a slow render between two waiting chunks does not start a new slice", async () => {
    const bursts: boolean[] = [];
    let now = 0;
    const burst = new ReadBurst((reading) => bursts.push(reading), () => now);
    async function* source() {
      for (let i = 0; i < 3; i++) yield i;
    }
    let pauses = 0;
    for await (const _ of burst.chunks(source())) {
      now += 4; // the chunk's lines
      if (burst.due()) {
        pauses++;
        await burst.pause();
      }
      queueMicrotask(() => (now += 10)); // a render, before the next chunk
    }
    expect(pauses).toBe(1);
  });

  test("a connection that ends in a burst ends the burst", async () => {
    const t = await slowLines(5);
    t.srv.send(Array.from({ length: 10 }, (_, i) => `:fern!f@h PRIVMSG #c :${i}`).join("\r\n"));
    await flush(1);
    t.s.stop();
    await flush(20);
    expect(t.bursts).toEqual([true, false]);
  });
});
